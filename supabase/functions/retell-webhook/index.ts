// retell-webhook
// Recibe eventos de Retell AI y actualiza la DB
//
// Eventos procesados: call_ended, call_analyzed
//
// Flujo en call_ended:
//   1. Actualizar conversación (timing, resultado)
//   2. Actualizar estado del contacto
//   3. Si fallido y quedan reintentos → encolar retry con delay
//   4. Disparar fill-workspace-slots para el workspace que liberó el slot (driver principal)
//
// Configurar en el dashboard de Retell:
//   URL: https://<project>.supabase.co/functions/v1/retell-webhook

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-retell-signature",
};

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  try {
    const event = await req.json();
    const { event: eventType, call } = event;

    console.log(`[webhook] ${eventType} — call_id: ${call?.call_id}`);

    if (!["call_ended", "call_analyzed"].includes(eventType)) {
      return json({ ok: true, skipped: true });
    }

    const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
    const SERVICE_KEY  = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase     = createClient(SUPABASE_URL, SERVICE_KEY);

    // ── Buscar conversación ───────────────────────────────────────────
    const { data: conv } = await supabase
      .from("conversations")
      .select("id, contact_id, campaign_id, workspace_id")
      .eq("retell_call_id", call.call_id)
      .single();

    if (!conv) {
      console.warn(`[webhook] Conversación no encontrada: ${call.call_id}`);
      return json({ ok: true, skipped: true });
    }

    // ── Resolver workspace_id ─────────────────────────────────────────
    let workspaceId = conv.workspace_id;
    if (!workspaceId && call.from_number) {
      const { data: ws } = await supabase
        .from("workspaces")
        .select("id")
        .eq("phone_number", call.from_number)
        .single();
      workspaceId = ws?.id ?? null;
    }

    // ── Determinar si la llamada fue exitosa ──────────────────────────
    const validDisconnect = ["user_hangup", "agent_hangup"].includes(call.disconnection_reason);
    const longEnough      = (call.duration_ms ?? 0) > 25_000;
    const notVoicemail    = call.call_analysis?.in_voicemail !== true;
    const analysisOk      = call.call_analysis?.call_successful !== false;
    const hasTranscript   = !!(call.transcript?.trim());
    const isSuccessful    = validDisconnect && longEnough && notVoicemail && analysisOk && hasTranscript;

    console.log(`[webhook] ${call.call_id} — exitosa: ${isSuccessful} (${call.duration_ms}ms, ${call.disconnection_reason})`);

    // ── Actualizar conversación ───────────────────────────────────────
    const convUpdates: Record<string, unknown> = {
      status:       "ended",
      result:       isSuccessful ? "successful" : "unsuccessful",
      workspace_id: workspaceId,
    };

    if (eventType === "call_ended") {
      Object.assign(convUpdates, {
        started_at:           call.start_timestamp ? new Date(call.start_timestamp).toISOString() : null,
        ended_at:             call.end_timestamp   ? new Date(call.end_timestamp).toISOString()   : new Date().toISOString(),
        duration_ms:          call.duration_ms          ?? null,
        disconnection_reason: call.disconnection_reason ?? null,
        recording_url:        call.recording_url        ?? null,
        cost_total:           call.call_cost?.combined_cost ?? null,
      });
    }

    if (eventType === "call_analyzed") {
      Object.assign(convUpdates, {
        transcript:    call.transcript              ?? null,
        summary:       call.call_analysis?.call_summary ?? null,
        analysis_json: call.call_analysis           ?? null,
        cost_total:    call.call_cost?.combined_cost ?? null,
      });
    }

    await supabase
      .from("conversations")
      .update(convUpdates)
      .eq("id", conv.id);

    // ── Actualizar contacto y manejar reintentos (solo en call_ended) ─
    if (conv.contact_id && eventType === "call_ended") {
      // Obtener datos del contacto y campaña en paralelo
      const [contactRes, campaignRes] = await Promise.all([
        supabase
          .from("campaign_contacts")
          .select("phone, dynamic_vars, attempts")
          .eq("id", conv.contact_id)
          .single(),
        supabase
          .from("campaigns")
          .select("max_attempts, retry_interval_minutes, agent_id")
          .eq("id", conv.campaign_id)
          .single(),
      ]);

      const contact         = contactRes.data;
      const campaign        = campaignRes.data;
      const maxAttempts     = campaign?.max_attempts         ?? 3;
      const retryIntervalMs = (campaign?.retry_interval_minutes ?? 60) * 60_000;
      const attempts        = contact?.attempts ?? 0;

      if (isSuccessful) {
        await supabase
          .from("campaign_contacts")
          .update({ status: "exitoso" })
          .eq("id", conv.contact_id);

        console.log(`[webhook] Contacto ${conv.contact_id} → exitoso`);

      } else {
        const newStatus = attempts >= maxAttempts ? "agotado" : "pendiente";

        await supabase
          .from("campaign_contacts")
          .update({ status: newStatus })
          .eq("id", conv.contact_id);

        console.log(`[webhook] Contacto ${conv.contact_id} → ${newStatus} (${attempts}/${maxAttempts})`);

        // Encolar reintento con delay si quedan intentos
        if (newStatus === "pendiente" && conv.campaign_id && contact?.phone) {
          const scheduledAt = new Date(Date.now() + retryIntervalMs).toISOString();
          await supabase.from("call_queue").insert({
            campaign_id:  conv.campaign_id,
            contact_id:   conv.contact_id,
            agent_id:     campaign?.agent_id ?? null,
            phone_number: contact.phone,
            dynamic_vars: contact.dynamic_vars || {},
            status:       "queued",
            scheduled_at: scheduledAt,
          });
          console.log(`[webhook] Reintento encolado para ${contact.phone} en ${scheduledAt}`);
        }
      }

      // Actualizar contadores de batch_execution (tracking display)
      if (workspaceId && conv.campaign_id) {
        const { data: batchExec } = await supabase
          .from("batch_executions")
          .select("id, contacts_called, contacts_answered")
          .eq("campaign_id", conv.campaign_id)
          .eq("workspace_id", workspaceId)
          .in("status", ["in_progress", "completed"])
          .order("attempt", { ascending: false })
          .limit(1)
          .single();

        if (batchExec) {
          const batchUpdates: Record<string, number> = {
            contacts_called: (batchExec.contacts_called ?? 0) + 1,
          };
          if (isSuccessful) {
            batchUpdates.contacts_answered = (batchExec.contacts_answered ?? 0) + 1;
          }
          await supabase
            .from("batch_executions")
            .update(batchUpdates)
            .eq("id", batchExec.id);
        }
      }
    }

    // ── Disparar fill-workspace-slots para refill inmediato del slot ──
    // Este es el driver principal de throughput: latencia ~1s
    if (eventType === "call_ended" && workspaceId) {
      fetch(`${SUPABASE_URL}/functions/v1/fill-workspace-slots`, {
        method: "POST",
        headers: {
          "Content-Type":  "application/json",
          "Authorization": `Bearer ${SERVICE_KEY}`,
          "apikey":        SERVICE_KEY,
        },
        body: JSON.stringify({ workspace_id: workspaceId }),
      }).catch((e) => console.error("[webhook] fill-workspace-slots error:", e.message));
    }

    return json({ ok: true });

  } catch (e: any) {
    console.error("[webhook] Error:", e.message);
    // Siempre retornar 200 para que Retell no reintente indefinidamente
    return json({ ok: false, error: e.message });
  }
});

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}
