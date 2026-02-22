// retell-agents
// Acciones: list, import, local, get, sync-all
//
// sync-all: itera todos los workspaces activos, importa agentes por nombre
//           deduplicado (mismo nombre = mismo agente abstracto) y los linkea
//           en workspace_agents con el retell_agent_id de cada workspace.
//
// Body: { action: "list" | "import" | "local" | "get" | "sync-all", ... }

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
    const body = await req.json().catch(() => ({}));
    const action: string = body.action || "list";

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    // ── LOCAL: leer agentes desde la DB ──────────────────────────────
    if (action === "local") {
      const { data, error } = await supabase
        .from("agents")
        .select("*")
        .eq("deleted", false)
        .order("imported_at", { ascending: false });

      if (error) throw error;

      return json({
        agents: (data || []).map((a) => ({
          agent_id:   a.retell_agent_id,
          agent_name: a.name,
          voice_id:   a.voice_id,
          db_id:      a.id,
        })),
      });
    }

    // ── LIST: traer agentes desde Retell API (global key, legacy) ────
    if (action === "list") {
      const RETELL_KEY = Deno.env.get("RETELL_API_KEY") ?? "";
      const res = await fetch(`${RETELL_BASE}/list-agents`, {
        headers: { Authorization: `Bearer ${RETELL_KEY}` },
      });
      if (!res.ok) throw new Error(`Retell API error: ${res.status}`);
      const retellAgents: any[] = await res.json();

      const { data: imported } = await supabase
        .from("agents")
        .select("retell_agent_id")
        .eq("deleted", false);
      const importedSet = new Set((imported || []).map((a) => a.retell_agent_id));

      return json({
        agents: retellAgents.map((a) => ({
          agent_id:         a.agent_id,
          agent_name:       a.agent_name,
          voice_id:         a.voice_id,
          already_imported: importedSet.has(a.agent_id),
        })),
      });
    }

    // ── SYNC-ALL: sincroniza agentes de todos los workspaces activos ──
    // Deduplica por nombre: mismo nombre = mismo agente abstracto.
    // Crea entradas en workspace_agents con el retell_agent_id de cada WS.
    if (action === "sync-all") {
      const { data: workspaces } = await supabase
        .from("workspaces")
        .select("id, nombre, retell_api_key")
        .eq("active", true);

      let totalImported = 0;

      for (const ws of workspaces ?? []) {
        // Listar agentes del workspace desde Retell
        const listRes = await fetch(`${RETELL_BASE}/list-agents`, {
          headers: { Authorization: `Bearer ${ws.retell_api_key}` },
        });
        if (!listRes.ok) {
          console.warn(`[sync-all] WS "${ws.nombre}": API inválida (${listRes.status})`);
          continue;
        }
        const retellAgents: any[] = await listRes.json();

        // IDs ya importados para este workspace
        const { data: existing } = await supabase
          .from("workspace_agents")
          .select("retell_agent_id")
          .eq("workspace_id", ws.id);
        const existingIds = new Set((existing ?? []).map((e) => e.retell_agent_id));

        const newAgents = retellAgents.filter((a) => !existingIds.has(a.agent_id));

        for (const retellAgent of newAgents) {
          // Obtener detalle completo
          const agentRes = await fetch(`${RETELL_BASE}/get-agent/${retellAgent.agent_id}`, {
            headers: { Authorization: `Bearer ${ws.retell_api_key}` },
          });
          if (!agentRes.ok) continue;
          const agentData = await agentRes.json();

          // Buscar agente abstracto por nombre (case-insensitive)
          let { data: abstractAgent } = await supabase
            .from("agents")
            .select("id")
            .ilike("name", agentData.agent_name)
            .eq("deleted", false)
            .maybeSingle();

          if (!abstractAgent) {
            // Crear agente abstracto (usando este retell_agent_id como canónico)
            const { data: newAbstract } = await supabase
              .from("agents")
              .upsert(
                {
                  retell_agent_id: agentData.agent_id,
                  name:            agentData.agent_name,
                  voice_id:        agentData.voice_id ?? null,
                  deleted:         false,
                },
                { onConflict: "retell_agent_id" },
              )
              .select()
              .single();
            abstractAgent = newAbstract;
          }

          if (!abstractAgent) continue;

          // Crear/actualizar entrada en workspace_agents
          await supabase
            .from("workspace_agents")
            .upsert(
              {
                workspace_id:    ws.id,
                agent_id:        abstractAgent.id,
                retell_agent_id: agentData.agent_id,
              },
              { onConflict: "workspace_id,agent_id" },
            );

          totalImported++;
          console.log(`[sync-all] WS "${ws.nombre}": "${agentData.agent_name}" → ${agentData.agent_id}`);
        }

        console.log(`[sync-all] WS "${ws.nombre}": ${newAgents.length} nuevos, ${retellAgents.length} total en Retell`);
      }

      console.log(`[sync-all] Total importados: ${totalImported}`);
      return json({ imported: totalImported });
    }

    // ── IMPORT: guardar agentes seleccionados (legacy, sin workspace) ─
    if (action === "import") {
      const agent_ids: string[] = body.agent_ids || [];
      if (!agent_ids.length) throw new Error("agent_ids es requerido");

      const RETELL_KEY = Deno.env.get("RETELL_API_KEY") ?? "";
      const imported: any[] = [];

      for (const agentId of agent_ids) {
        const res = await fetch(`${RETELL_BASE}/get-agent/${agentId}`, {
          headers: { Authorization: `Bearer ${RETELL_KEY}` },
        });
        if (!res.ok) {
          console.warn(`[WARN] No se pudo obtener agente ${agentId}: ${res.status}`);
          continue;
        }
        const agent = await res.json();

        const { data, error } = await supabase
          .from("agents")
          .upsert(
            {
              retell_agent_id: agent.agent_id,
              name:            agent.agent_name,
              voice_id:        agent.voice_id ?? null,
              deleted:         false,
            },
            { onConflict: "retell_agent_id" },
          )
          .select()
          .single();

        if (error) {
          console.error(`[ERROR] Agente ${agentId}:`, error.message);
        } else {
          imported.push(data);
        }
      }

      return json({ imported, count: imported.length });
    }

    // ── GET: detalle de un agente + variables dinámicas del prompt ────
    if (action === "get") {
      const agentRetellId: string = body.agent_id;
      if (!agentRetellId) throw new Error("agent_id es requerido");

      // Buscar el agente abstracto en DB
      const { data: abstractAgent } = await supabase
        .from("agents")
        .select("id")
        .eq("retell_agent_id", agentRetellId)
        .eq("deleted", false)
        .maybeSingle();

      // Obtener API key desde el workspace que tiene este agente
      let apiKey: string = Deno.env.get("RETELL_API_KEY") ?? "";
      let retellIdToFetch = agentRetellId;

      if (abstractAgent) {
        const { data: wa } = await supabase
          .from("workspace_agents")
          .select("retell_agent_id, workspace_id")
          .eq("agent_id", abstractAgent.id)
          .limit(1)
          .maybeSingle();

        if (wa) {
          retellIdToFetch = wa.retell_agent_id;
          const { data: wsData } = await supabase
            .from("workspaces")
            .select("retell_api_key")
            .eq("id", wa.workspace_id)
            .single();
          if (wsData?.retell_api_key) apiKey = wsData.retell_api_key;
        }
      }

      const res = await fetch(`${RETELL_BASE}/get-agent/${retellIdToFetch}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      if (!res.ok) throw new Error(`Retell API error: ${res.status}`);
      const agent = await res.json();

      const agentStr    = JSON.stringify(agent);
      const matches     = [...agentStr.matchAll(/\{\{(\w+)\}\}/g)];
      const dynamicVars = [...new Set(matches.map((m) => m[1]))];

      return json({
        agent_id:     agent.agent_id,
        agent_name:   agent.agent_name,
        dynamic_vars: dynamicVars,
      });
    }

    throw new Error(`Acción inválida: ${action}`);
  } catch (e: any) {
    console.error("[ERROR] retell-agents:", e.message);
    return json({ error: e.message }, 400);
  }
});

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}
