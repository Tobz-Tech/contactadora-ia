// orchestrator
// Safety net: corre cada 1 minuto via cron de Supabase
//
// Responsabilidades:
//   1. Reset de llamadas stuck (in_progress > 15 min sin webhook)
//   2. Para cada campaña activa dentro de horario:
//        → dispara fill-workspace-slots por cada workspace (fire & forget)
//   3. Detección de campañas completadas → state = "finalizada"
//
// El driver principal de throughput es retell-webhook → fill-workspace-slots.
// Este orchestrator es el fallback para slots que quedaron vacíos por webhooks perdidos.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const STUCK_CALL_MINUTES = 15;

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
  const SERVICE_KEY  = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase     = createClient(SUPABASE_URL, SERVICE_KEY);

  try {
    // ── 0. Auto-activar campañas "creada" cuya startDate ya llegó ──────
    const todayStr = new Date().toISOString().split("T")[0];
    const { data: pendingCamps } = await supabase
      .from("campaigns")
      .select("id, name, workspace_ids, agent_id, start_hour, end_hour")
      .eq("state", "creada")
      .not("start_date", "is", null)
      .lte("start_date", todayStr);

    for (const camp of pendingCamps ?? []) {
      // Verificar que esté dentro del horario del día
      const now    = new Date();
      const baTime = new Date(now.getTime() - 3 * 60 * 60 * 1000);
      const nowMin = baTime.getHours() * 60 + baTime.getMinutes();
      const [sh, sm] = (camp.start_hour ?? "09:00").split(":").map(Number);
      const [eh, em] = (camp.end_hour   ?? "18:00").split(":").map(Number);
      if (nowMin < sh * 60 + sm || nowMin > eh * 60 + em) continue;

      // Activar campaña
      await supabase.from("campaigns").update({ state: "activa" }).eq("id", camp.id);

      // Encolar contactos pendientes
      const { data: pendingContacts } = await supabase
        .from("campaign_contacts")
        .select("id, phone, dynamic_vars")
        .eq("campaign_id", camp.id)
        .eq("status", "pendiente");

      if (pendingContacts?.length) {
        const ts      = new Date().toISOString();
        const batches = (camp.workspace_ids ?? []).length || 1;
        const qItems  = pendingContacts.map((c, i) => ({
          campaign_id:  camp.id,
          contact_id:   c.id,
          agent_id:     camp.agent_id,
          phone_number: c.phone,
          dynamic_vars: c.dynamic_vars || {},
          status:       "queued",
          scheduled_at: ts,
          batch_number: (i % batches) + 1,
        }));
        await supabase.from("call_queue").insert(qItems);

        for (const wsId of camp.workspace_ids ?? []) {
          fireAndForget(`${SUPABASE_URL}/functions/v1/fill-workspace-slots`, SERVICE_KEY, {
            workspace_id: wsId,
          });
        }
        console.log(`[orchestrator] Campaña "${camp.name}" auto-activada: ${pendingContacts.length} contactos encolados`);
      }
    }

    // ── 1. Reset de llamadas stuck ──────────────────────────────────
    const { data: stuckReset } = await supabase.rpc("reset_stuck_calls", {
      p_minutes: STUCK_CALL_MINUTES,
    });
    if ((stuckReset ?? 0) > 0) {
      console.log(`[orchestrator] ${stuckReset} llamadas stuck reseteadas`);
    }

    // ── 2. Campañas activas ─────────────────────────────────────────
    const { data: campaigns, error: campErr } = await supabase
      .from("campaigns")
      .select("id, name, workspace_ids, start_date, active_weekdays, start_hour, end_hour")
      .eq("state", "activa");

    if (campErr) throw campErr;
    if (!campaigns?.length) {
      console.log("[orchestrator] Sin campañas activas");
      return json({ processed: 0, stuck_reset: stuckReset ?? 0 });
    }

    console.log(`[orchestrator] Campañas activas: ${campaigns.length}`);

    let triggeredFills = 0;
    let completedCamps = 0;

    for (const campaign of campaigns) {
      try {
        // ── Verificar ventana horaria ──────────────────────────────
        if (!isWithinTimeWindow(campaign)) {
          console.log(`[orchestrator] Campaña "${campaign.name}": fuera de horario`);
          continue;
        }

        const workspaceIds: string[] = campaign.workspace_ids ?? [];

        // ── Disparar fill-workspace-slots por workspace (fire & forget) ──
        for (const wsId of workspaceIds) {
          fireAndForget(`${SUPABASE_URL}/functions/v1/fill-workspace-slots`, SERVICE_KEY, {
            workspace_id: wsId,
          });
          triggeredFills++;
        }

        // ── Verificar si la campaña terminó ───────────────────────
        const completed = await checkCampaignCompletion(supabase, campaign.id);
        if (completed) completedCamps++;

      } catch (e: any) {
        console.error(`[orchestrator] Error en campaña ${campaign.id}:`, e.message);
      }
    }

    console.log(`[orchestrator] Fills disparados: ${triggeredFills}, Finalizadas: ${completedCamps}`);

    return json({
      processed:   campaigns.length,
      fills_fired: triggeredFills,
      completed:   completedCamps,
      stuck_reset: stuckReset ?? 0,
    });

  } catch (e: any) {
    console.error("[orchestrator] Error fatal:", e.message);
    return json({ error: e.message }, 500);
  }
});

// ── Verifica si una campaña está dentro de su ventana horaria ────────────
function isWithinTimeWindow(campaign: Record<string, any>): boolean {
  // Campañas con start_date explícita fueron iniciadas manualmente → sin restricción horaria
  if (campaign.start_date) return true;

  // Hora actual en Argentina (UTC-3)
  const now    = new Date();
  const baTime = new Date(now.getTime() - 3 * 60 * 60 * 1000);

  // DOW: JS/pg usa 0=Sun..6=Sat, la app usa 0=Lun..6=Dom → (jsDow + 6) % 7
  const appDay    = (baTime.getDay() + 6) % 7;
  const activeDays: number[] = campaign.active_weekdays ?? [0, 1, 2, 3, 4];

  if (!activeDays.includes(appDay)) return false;

  const currentMin = baTime.getHours() * 60 + baTime.getMinutes();
  const [startH, startM] = (campaign.start_hour ?? "09:00").split(":").map(Number);
  const [endH,   endM  ] = (campaign.end_hour   ?? "18:00").split(":").map(Number);

  return currentMin >= startH * 60 + startM && currentMin <= endH * 60 + endM;
}

// ── Detecta si una campaña terminó y la marca como finalizada ────────────
async function checkCampaignCompletion(
  supabase: ReturnType<typeof createClient>,
  campaignId: string,
): Promise<boolean> {
  const [pendingRes, activeQueueRes] = await Promise.all([
    supabase
      .from("campaign_contacts")
      .select("id", { count: "exact", head: true })
      .eq("campaign_id", campaignId)
      .eq("status", "pendiente"),
    supabase
      .from("call_queue")
      .select("id", { count: "exact", head: true })
      .eq("campaign_id", campaignId)
      .in("status", ["queued", "in_progress"]),
  ]);

  const pending     = pendingRes.count     ?? 0;
  const activeQueue = activeQueueRes.count ?? 0;

  if (pending > 0 || activeQueue > 0) return false;

  console.log(`[orchestrator] Campaña ${campaignId} completada → finalizando`);

  await Promise.all([
    supabase
      .from("campaigns")
      .update({ state: "finalizada" })
      .eq("id", campaignId),
    supabase
      .from("batch_executions")
      .update({ status: "completed", finished_at: new Date().toISOString() })
      .eq("campaign_id", campaignId)
      .in("status", ["queued", "in_progress", "waiting_retry"]),
  ]);

  return true;
}

function fireAndForget(url: string, serviceKey: string, body: unknown) {
  fetch(url, {
    method:  "POST",
    headers: {
      "Content-Type":  "application/json",
      "Authorization": `Bearer ${serviceKey}`,
      "apikey":        serviceKey,
    },
    body: JSON.stringify(body),
  }).catch((e) => console.error("[orchestrator] fire&forget error:", e.message));
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}
