// execute-queued-calls
// Lee la call_queue y ejecuta las llamadas pendientes via Retell API
// Usa la API key del workspace de cada llamada (no una key global)
//
// Body: {} (sin parámetros)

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
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
    const SERVICE_KEY  = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    const supabase = createClient(SUPABASE_URL, SERVICE_KEY);

    // ── Leer llamadas encoladas ────────────────────────────────────
    // Limite conservador; verificaremos concurrencia por workspace
    const { data: queued, error: queueError } = await supabase
      .from("call_queue")
      .select(`
        *,
        campaigns ( state ),
        agents    ( retell_agent_id )
      `)
      .eq("status", "queued")
      .lte("scheduled_at", new Date().toISOString())
      .order("scheduled_at", { ascending: true })
      .limit(100);

    if (queueError) throw queueError;
    if (!queued?.length) return json({ executed: 0 });

    // ── Cache de workspaces para evitar múltiples queries ─────────
    const workspaceCache: Record<string, any> = {};

    const getWorkspace = async (wsId: string) => {
      if (workspaceCache[wsId]) return workspaceCache[wsId];
      const { data: ws } = await supabase
        .from("workspaces")
        .select("*")
        .eq("id", wsId)
        .single();
      if (ws) workspaceCache[wsId] = ws;
      return ws;
    };

    // ── Verificar concurrencia por workspace ───────────────────────
    // Agrupar items por workspace_id para hacer 1 query por workspace distinto
    const wsIds = [...new Set(queued.map((q: any) => q.workspace_id).filter(Boolean))];

    // Contar activos (executing) por workspace
    const wsActiveCounts: Record<string, number> = {};
    for (const wsId of wsIds) {
      const { count } = await supabase
        .from("call_queue")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", wsId)
        .eq("status", "executing");
      wsActiveCounts[wsId] = count ?? 0;
    }

    // Límites disponibles por workspace
    const wsSlots: Record<string, number> = {};
    for (const wsId of wsIds) {
      const ws = await getWorkspace(wsId);
      if (ws) {
        wsSlots[wsId] = Math.max(0, ws.max_concurrent - wsActiveCounts[wsId]);
      }
    }

    // Para items sin workspace_id (legacy), usar RETELL_API_KEY global si existe
    const RETELL_KEY_GLOBAL = Deno.env.get("RETELL_API_KEY");

    let executed = 0;

    for (const item of queued) {
      // Saltar si la campaña fue pausada/finalizada mientras esperaba
      if (item.campaigns?.state !== "activa") {
        await supabase
          .from("call_queue")
          .update({ status: "cancelled" })
          .eq("id", item.id);
        console.log(`[INFO] Cola ${item.id}: campaña ya no activa, cancelado`);
        continue;
      }

      // Determinar API key y datos de la llamada
      let retellKey: string;
      let fromNumber: string;
      let agentId: string | undefined;

      if (item.workspace_id) {
        const ws = await getWorkspace(item.workspace_id);
        if (!ws) {
          console.warn(`[WARN] Cola ${item.id}: workspace ${item.workspace_id} no encontrado`);
          continue;
        }

        // Verificar slots disponibles para este workspace
        wsSlots[item.workspace_id] = wsSlots[item.workspace_id] ?? 0;
        if (wsSlots[item.workspace_id] <= 0) {
          console.log(`[INFO] Cola ${item.id}: workspace ${ws.nombre} sin slots disponibles`);
          continue;
        }
        wsSlots[item.workspace_id]--;

        retellKey  = ws.retell_api_key;
        fromNumber = ws.phone_number;
        agentId    = ws.retell_agent_id;
      } else {
        // Flujo legacy: usa API key global
        if (!RETELL_KEY_GLOBAL) {
          console.warn(`[WARN] Cola ${item.id}: sin workspace_id y sin RETELL_API_KEY global`);
          continue;
        }
        retellKey  = RETELL_KEY_GLOBAL;
        fromNumber = item.from_number;
        agentId    = item.agents?.retell_agent_id;
      }

      // Marcar como ejecutando
      await supabase
        .from("call_queue")
        .update({ status: "executing", last_attempt_at: new Date().toISOString() })
        .eq("id", item.id);

      try {
        // ── Hacer la llamada vía Retell API ──────────────────────
        const callRes = await fetch(`${RETELL_BASE}/v2/create-phone-call`, {
          method: "POST",
          headers: {
            "Content-Type":  "application/json",
            "Authorization": `Bearer ${retellKey}`,
          },
          body: JSON.stringify({
            from_number:                  fromNumber,
            to_number:                    item.phone_number,
            override_agent_id:            agentId,
            retell_llm_dynamic_variables: item.dynamic_vars || {},
          }),
        });

        if (!callRes.ok) {
          const errBody = await callRes.text();
          throw new Error(`Retell ${callRes.status}: ${errBody}`);
        }

        const callData     = await callRes.json();
        const retellCallId = callData.call_id;

        // ── Registrar en conversations ────────────────────────────
        const { data: conv } = await supabase
          .from("conversations")
          .insert({
            retell_call_id: retellCallId,
            campaign_id:    item.campaign_id,
            agent_id:       item.agent_id,
            contact_id:     item.contact_id,
            from_number:    fromNumber,
            to_number:      item.phone_number,
            status:         "ongoing",
            dynamic_vars:   item.dynamic_vars,
            workspace_id:   item.workspace_id ?? null,
          })
          .select("id")
          .single();

        // ── Actualizar contacto ───────────────────────────────────
        const { data: contact } = await supabase
          .from("campaign_contacts")
          .select("attempts")
          .eq("id", item.contact_id)
          .single();

        await supabase
          .from("campaign_contacts")
          .update({
            attempts:     (contact?.attempts ?? 0) + 1,
            last_attempt: new Date().toISOString(),
            status:       "contactado",
            last_call_id: conv?.id ?? null,
          })
          .eq("id", item.contact_id);

        // ── Completar entrada en la cola ──────────────────────────
        await supabase
          .from("call_queue")
          .update({ status: "completed", retell_call_id: retellCallId })
          .eq("id", item.id);

        executed++;
        console.log(`[INFO] Llamada creada: ${retellCallId} → ${item.phone_number} (workspace: ${item.workspace_id ?? "legacy"})`);

      } catch (callErr: any) {
        console.error(`[ERROR] Cola ${item.id} — llamada fallida:`, callErr.message);

        await supabase
          .from("call_queue")
          .update({ status: "failed", error_message: callErr.message })
          .eq("id", item.id);

        // Actualizar intentos del contacto
        const { data: contact } = await supabase
          .from("campaign_contacts")
          .select("attempts, campaigns(max_attempts)")
          .eq("id", item.contact_id)
          .single();

        const newAttempts = (contact?.attempts ?? 0) + 1;
        const maxAttempts = (contact as any)?.campaigns?.max_attempts ?? 3;
        const newStatus   = newAttempts >= maxAttempts ? "agotado" : "pendiente";

        await supabase
          .from("campaign_contacts")
          .update({
            attempts:     newAttempts,
            last_attempt: new Date().toISOString(),
            status:       newStatus,
          })
          .eq("id", item.contact_id);
      }
    }

    return json({ executed });
  } catch (e: any) {
    console.error("[ERROR] execute-queued-calls:", e.message);
    return json({ error: e.message }, 500);
  }
});

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}
