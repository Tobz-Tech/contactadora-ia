// manage-workspaces
// Gestión de workspaces de Retell.
// Los workspaces se insertan manualmente en la tabla "workspaces" de Supabase
// (nombre + retell_api_key). Desde acá se sincronizan agente y número desde Retell.
//
// Body: { action: "list" | "fetch-retell" | "update" | "delete" | "test" }
//
// list         → Listar todos los workspaces con estado (pendiente / listo) y llamadas activas
// fetch-retell → { id }  Conecta a Retell con la API key del workspace y devuelve
//                         { agents: [...], phone_numbers: [...] }
// update       → { id, retell_agent_id?, phone_number?, max_concurrent?, active? }
// delete       → { id }  (soft delete: active = false)
// test         → { id }  Valida la API key y verifica que el agente configurado exista

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const RETELL_BASE = "https://api.retellai.com";

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  try {
    const body   = await req.json().catch(() => ({}));
    const action: string = body.action || "list";

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    // ── LIST ────────────────────────────────────────────────────────
    if (action === "list") {
      const { data: workspaces, error } = await supabase
        .from("workspaces")
        .select("*")
        .order("nombre");

      if (error) throw error;

      // Contar llamadas activas por workspace
      const wsIds = (workspaces || []).map((w) => w.id);
      const activeCounts: Record<string, number> = {};

      if (wsIds.length > 0) {
        const { data: activeCalls } = await supabase
          .from("call_queue")
          .select("workspace_id")
          .in("workspace_id", wsIds)
          .in("status", ["queued", "executing"]);

        for (const call of activeCalls || []) {
          activeCounts[call.workspace_id] = (activeCounts[call.workspace_id] || 0) + 1;
        }
      }

      return json({
        workspaces: (workspaces || []).map((w) => ({
          ...w,
          retell_api_key: "***",              // nunca exponer la key al frontend
          active_calls:   activeCounts[w.id] || 0,
          is_pending:     !w.phone_number,    // sin número = pendiente
        })),
      });
    }

    // ── FETCH-RETELL ─────────────────────────────────────────────────
    // Conecta a Retell con la API key del workspace y devuelve agentes y números
    if (action === "fetch-retell") {
      const { id } = body;
      if (!id) throw new Error("id es requerido");

      const { data: ws, error: wsErr } = await supabase
        .from("workspaces")
        .select("retell_api_key, nombre")
        .eq("id", id)
        .single();

      if (wsErr || !ws) throw new Error("Workspace no encontrado");

      // Llamar a Retell en paralelo
      const [agentsRes, phonesRes] = await Promise.all([
        fetch(`${RETELL_BASE}/list-agents`, {
          headers: { Authorization: `Bearer ${ws.retell_api_key}` },
        }),
        fetch(`${RETELL_BASE}/list-phone-numbers`, {
          headers: { Authorization: `Bearer ${ws.retell_api_key}` },
        }),
      ]);

      if (!agentsRes.ok) {
        throw new Error(`API key inválida o sin acceso a Retell (HTTP ${agentsRes.status})`);
      }

      const agents: any[]       = await agentsRes.json();
      const phoneNumbers: any[] = phonesRes.ok ? await phonesRes.json() : [];

      console.log(`[INFO] Workspace "${ws.nombre}": ${agents.length} agentes, ${phoneNumbers.length} números en Retell`);

      return json({
        agents: agents.map((a) => ({
          agent_id:   a.agent_id,
          agent_name: a.agent_name ?? a.agent_id,
        })),
        phone_numbers: phoneNumbers.map((p) => ({
          phone_number: p.phone_number,
          nickname:     p.nickname ?? null,
        })),
      });
    }

    // ── UPDATE ──────────────────────────────────────────────────────
    if (action === "update") {
      const { id, ...updates } = body;
      if (!id) throw new Error("id es requerido");

      const allowed = ["retell_agent_id", "phone_number", "max_concurrent", "active", "nombre", "retell_api_key"];
      const filtered: Record<string, unknown> = {};
      for (const key of allowed) {
        if (key in updates) filtered[key] = updates[key];
      }

      if (Object.keys(filtered).length === 0) throw new Error("No hay campos para actualizar");

      const { data, error } = await supabase
        .from("workspaces")
        .update(filtered)
        .eq("id", id)
        .select()
        .single();

      if (error) throw error;

      return json({
        workspace: {
          ...data,
          retell_api_key: "***",
          is_pending: !data.phone_number,
        },
      });
    }

    // ── DELETE (soft) ───────────────────────────────────────────────
    if (action === "delete") {
      const { id } = body;
      if (!id) throw new Error("id es requerido");

      const { error } = await supabase
        .from("workspaces")
        .update({ active: false })
        .eq("id", id);

      if (error) throw error;

      console.log(`[INFO] Workspace desactivado: ${id}`);
      return json({ success: true });
    }

    // ── TEST ────────────────────────────────────────────────────────
    if (action === "test") {
      const { id } = body;
      if (!id) throw new Error("id es requerido");

      const { data: ws, error: wsErr } = await supabase
        .from("workspaces")
        .select("*")
        .eq("id", id)
        .single();

      if (wsErr || !ws) throw new Error("Workspace no encontrado");

      try {
        const res = await fetch(`${RETELL_BASE}/list-agents`, {
          headers: { Authorization: `Bearer ${ws.retell_api_key}` },
        });

        if (!res.ok) {
          return json({ valid: false, error: `Retell respondió ${res.status}` });
        }

        const agents: any[] = await res.json();
        const agentFound = ws.retell_agent_id
          ? agents.some((a) => a.agent_id === ws.retell_agent_id)
          : null;

        return json({
          valid:        true,
          agent_count:  agents.length,
          agent_found:  agentFound,
          agent_id:     ws.retell_agent_id ?? null,
          is_pending:   !ws.phone_number,
        });
      } catch (e: any) {
        return json({ valid: false, error: e.message });
      }
    }

    throw new Error(`Acción inválida: ${action}`);
  } catch (e: any) {
    console.error("[ERROR] manage-workspaces:", e.message);
    return json({ error: e.message }, 400);
  }
});

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}
