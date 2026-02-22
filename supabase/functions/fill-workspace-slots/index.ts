// fill-workspace-slots
// Claim atómico de slots libres en un workspace + dial inmediato vía Retell API
//
// Body: { workspace_id: string }
//
// Llamado por:
//   - retell-webhook (call_ended): refill inmediato del slot que se liberó
//   - orchestrator (cron 1min):   safety net para slots que quedaron vacíos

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
    const { workspace_id } = body;

    if (!workspace_id) throw new Error("workspace_id es requerido");

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const result = await fillWorkspaceSlots(supabase, workspace_id);
    return json(result);
  } catch (e: any) {
    console.error("[fill-workspace-slots] Error:", e.message);
    return json({ error: e.message }, 500);
  }
});

async function fillWorkspaceSlots(
  supabase: ReturnType<typeof createClient>,
  workspaceId: string,
) {
  // ── 1. Obtener workspace ────────────────────────────────────────────
  const { data: ws } = await supabase
    .from("workspaces")
    .select("id, nombre, retell_api_key, phone_number, max_concurrent, active, consecutive_failures")
    .eq("id", workspaceId)
    .single();

  if (!ws?.active || !ws?.phone_number || !ws?.retell_api_key) {
    console.log(`[fill] Workspace ${workspaceId}: inactivo o sin configurar`);
    return { called: 0, reason: "workspace not ready" };
  }

  // Deshabilitar workspace con demasiados fallos consecutivos
  if ((ws.consecutive_failures ?? 0) >= 10) {
    console.warn(`[fill] Workspace ${ws.nombre}: ${ws.consecutive_failures} fallos consecutivos → desactivando`);
    await supabase
      .from("workspaces")
      .update({ active: false })
      .eq("id", workspaceId);
    return { called: 0, reason: "workspace disabled" };
  }

  // ── 2. Calcular slots libres ────────────────────────────────────────
  const { count: activeCount } = await supabase
    .from("call_queue")
    .select("id", { count: "exact", head: true })
    .eq("workspace_id", workspaceId)
    .eq("status", "in_progress");

  const freeSlots = Math.max(0, ws.max_concurrent - (activeCount ?? 0));

  if (freeSlots === 0) {
    console.log(`[fill] ${ws.nombre}: sin slots libres (${activeCount}/${ws.max_concurrent})`);
    return { called: 0, reason: "no free slots" };
  }

  console.log(`[fill] ${ws.nombre}: ${freeSlots} slots libres, reclamando...`);

  // ── 3. Claim atómico via RPC (FOR UPDATE SKIP LOCKED) ──────────────
  const { data: claimed, error: claimErr } = await supabase.rpc("claim_queued_calls", {
    p_workspace_id: workspaceId,
    p_slots:        freeSlots,
  });

  if (claimErr) {
    console.error(`[fill] ${ws.nombre}: error en claim:`, claimErr.message);
    return { called: 0, error: claimErr.message };
  }

  if (!claimed?.length) {
    console.log(`[fill] ${ws.nombre}: cola vacía`);
    return { called: 0, reason: "empty queue" };
  }

  console.log(`[fill] ${ws.nombre}: ${claimed.length} contactos reclamados`);

  // ── 4. Workspace-specific agent IDs + info de campañas ─────────────
  const campaignIds = [...new Set((claimed as any[]).map((c) => c.q_campaign_id))];
  const agentIds    = [...new Set((claimed as any[]).map((c) => c.q_agent_id).filter(Boolean))];

  const [campaignRes, wsAgentRes] = await Promise.all([
    supabase
      .from("campaigns")
      .select("id, max_attempts, retry_interval_minutes")
      .in("id", campaignIds),
    supabase
      .from("workspace_agents")
      .select("agent_id, retell_agent_id")
      .eq("workspace_id", workspaceId)
      .in("agent_id", agentIds),
  ]);

  // Mapa: agent_id (UUID abstracto) → retell_agent_id del workspace
  const wsAgentMap: Record<string, string> = {};
  for (const wa of wsAgentRes.data ?? []) wsAgentMap[wa.agent_id] = wa.retell_agent_id;

  const campaignMap: Record<string, any> = {};
  for (const c of campaignRes.data ?? []) campaignMap[c.id] = c;

  // ── 5. Dial en paralelo ─────────────────────────────────────────────
  const results = await Promise.allSettled(
    (claimed as any[]).map((item) =>
      dialContact(supabase, ws, item, campaignMap[item.q_campaign_id], wsAgentMap),
    ),
  );

  const called   = results.filter((r) => r.status === "fulfilled").length;
  const failed   = results.length - called;

  console.log(`[fill] ${ws.nombre}: ${called} OK, ${failed} fallos`);

  // Reset consecutive_failures si hubo éxitos
  if (called > 0 && (ws.consecutive_failures ?? 0) > 0) {
    await supabase
      .from("workspaces")
      .update({ consecutive_failures: 0 })
      .eq("id", workspaceId);
  }

  return { called, failed, workspace: ws.nombre };
}

async function dialContact(
  supabase: ReturnType<typeof createClient>,
  ws: Record<string, any>,
  item: Record<string, any>,
  campaign: Record<string, any> | undefined,
  wsAgentMap: Record<string, string>,
) {
  // Usar el retell_agent_id específico del workspace para este agente
  const agentId    = wsAgentMap[item.q_agent_id] ?? ws.retell_agent_id;
  const maxAttempts = campaign?.max_attempts ?? 3;

  try {
    // ── Llamada via Retell API ────────────────────────────────────────
    const callRes = await fetch(`${RETELL_BASE}/v2/create-phone-call`, {
      method: "POST",
      headers: {
        "Content-Type":  "application/json",
        "Authorization": `Bearer ${ws.retell_api_key}`,
      },
      body: JSON.stringify({
        from_number:                  ws.phone_number,
        to_number:                    item.q_phone_number,
        override_agent_id:            agentId,
        retell_llm_dynamic_variables: item.q_dynamic_vars || {},
      }),
    });

    if (!callRes.ok) {
      const errBody = await callRes.text();
      throw new Error(`Retell ${callRes.status}: ${errBody}`);
    }

    const { call_id } = await callRes.json();

    // ── Obtener attempts actuales del contacto ────────────────────────
    const { data: contact } = await supabase
      .from("campaign_contacts")
      .select("attempts")
      .eq("id", item.q_contact_id)
      .single();

    // ── Actualizar DB en paralelo ─────────────────────────────────────
    await Promise.all([
      supabase.from("conversations").insert({
        retell_call_id: call_id,
        campaign_id:    item.q_campaign_id,
        agent_id:       item.q_agent_id,
        contact_id:     item.q_contact_id,
        from_number:    ws.phone_number,
        to_number:      item.q_phone_number,
        status:         "ongoing",
        dynamic_vars:   item.q_dynamic_vars,
        workspace_id:   ws.id,
      }),

      supabase
        .from("campaign_contacts")
        .update({
          attempts:     (contact?.attempts ?? 0) + 1,
          last_attempt: new Date().toISOString(),
          status:       "contactado",
        })
        .eq("id", item.q_contact_id),

      supabase
        .from("call_queue")
        .update({
          status:         "completed",
          retell_call_id: call_id,
          completed_at:   new Date().toISOString(),
        })
        .eq("id", item.q_id),
    ]);

    console.log(`[dial] ✓ ${call_id} → ${item.q_phone_number}`);

  } catch (err: any) {
    console.error(`[dial] ✗ ${item.q_phone_number}:`, err.message);

    // Incrementar fallos del workspace (best-effort, no bloqueante)
    supabase
      .from("workspaces")
      .select("consecutive_failures")
      .eq("id", ws.id)
      .single()
      .then(({ data: w }) =>
        supabase
          .from("workspaces")
          .update({
            consecutive_failures: (w?.consecutive_failures ?? 0) + 1,
            last_failure_at:      new Date().toISOString(),
          })
          .eq("id", ws.id),
      )
      .catch(() => {});

    // Obtener intentos actuales del contacto
    const { data: contact } = await supabase
      .from("campaign_contacts")
      .select("attempts")
      .eq("id", item.q_contact_id)
      .single();

    const newAttempts = (contact?.attempts ?? 0) + 1;
    const isExhausted = newAttempts >= maxAttempts;

    await Promise.all([
      // Re-encolar (retry en 1 min) o marcar como fallido si agotado
      isExhausted
        ? supabase.from("call_queue").update({
            status:         "failed",
            failure_reason: err.message,
            completed_at:   new Date().toISOString(),
          }).eq("id", item.q_id)
        : supabase.from("call_queue").update({
            status:         "queued",
            workspace_id:   null,
            from_number:    null,
            started_at:     null,
            scheduled_at:   new Date(Date.now() + 60_000).toISOString(),
            failure_reason: err.message,
          }).eq("id", item.q_id),

      supabase.from("campaign_contacts").update({
        attempts:     newAttempts,
        last_attempt: new Date().toISOString(),
        status:       isExhausted ? "agotado" : "pendiente",
      }).eq("id", item.q_contact_id),
    ]);

    throw err; // Re-throw para que Promise.allSettled lo cuente como fallo
  }
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}
