// enqueue-calls
// Selecciona contactos elegibles de un batch y los encola en call_queue
// Luego dispara execute-queued-calls
//
// Body: { batch_execution_id: string }
//
// El orquestador llama a esta función por cada batch_execution en estado "in_progress"

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// Convierte "HH:MM" a minutos desde la medianoche
function timeToMinutes(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

// Hora actual en Buenos Aires (UTC-3)
function nowBuenosAires(): Date {
  const now   = new Date();
  const utcMs = now.getTime() + now.getTimezoneOffset() * 60_000;
  return new Date(utcMs - 3 * 60 * 60 * 1000);
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  try {
    const body = await req.json().catch(() => ({}));
    const { batch_execution_id } = body;

    if (!batch_execution_id) throw new Error("batch_execution_id es requerido");

    const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
    const SERVICE_KEY  = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    const supabase = createClient(SUPABASE_URL, SERVICE_KEY);

    // ── Obtener datos del batch_execution ──────────────────────────
    const { data: batchExec, error: beErr } = await supabase
      .from("batch_executions")
      .select("*, workspaces(*)")
      .eq("id", batch_execution_id)
      .single();

    if (beErr || !batchExec) throw new Error("batch_execution no encontrado");

    const workspace = batchExec.workspaces;
    if (!workspace) throw new Error("Workspace no encontrado para este batch");

    // ── Obtener la campaña ─────────────────────────────────────────
    const { data: campaign, error: campErr } = await supabase
      .from("campaigns")
      .select("*, agents(id, retell_agent_id)")
      .eq("id", batchExec.campaign_id)
      .single();

    if (campErr || !campaign) throw new Error("Campaña no encontrada");

    // ── Verificar que la campaña sigue activa ──────────────────────
    if (campaign.state !== "activa") {
      console.log(`[INFO] enqueue-calls: campaña ${campaign.id} ya no activa (${campaign.state})`);
      return json({ enqueued: 0, reason: "Campaña no activa" });
    }

    // ── Validar ventana horaria Buenos Aires ───────────────────────
    // Las campañas con start_date definida fueron iniciadas manualmente por el usuario.
    // En ese caso NO aplicamos restricciones de día/hora: se ejecutan cuando el usuario
    // decide, no según un horario recurrente.
    const hasDateRange = !!campaign.start_date;

    if (!hasDateRange) {
      const now            = nowBuenosAires();
      const currentDay     = (now.getDay() + 6) % 7; // 0=Lun..6=Dom
      const currentMinutes = now.getHours() * 60 + now.getMinutes();

      console.log(`[INFO] enqueue-calls batch ${batch_execution_id} — día ${currentDay}, hora ${now.getHours()}:${String(now.getMinutes()).padStart(2, "0")}`);

      if (!campaign.active_weekdays.includes(currentDay)) {
        return json({ enqueued: 0, reason: `Día ${currentDay} no activo` });
      }

      const startMin = timeToMinutes(campaign.start_hour);
      const endMin   = timeToMinutes(campaign.end_hour);
      if (currentMinutes < startMin || currentMinutes > endMin) {
        return json({ enqueued: 0, reason: `Fuera de horario (${campaign.start_hour}-${campaign.end_hour})` });
      }
    } else {
      console.log(`[INFO] enqueue-calls batch ${batch_execution_id} — campaña con fecha, sin restricción horaria`);
    }

    // ── Verificar slots disponibles en este workspace ──────────────
    const { count: activeCount } = await supabase
      .from("call_queue")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", workspace.id)
      .in("status", ["queued", "executing"]);

    const slotsDisponibles = Math.max(0, workspace.max_concurrent - (activeCount ?? 0));
    if (slotsDisponibles === 0) {
      console.log(`[INFO] Workspace ${workspace.id}: sin slots disponibles (${activeCount}/${workspace.max_concurrent})`);
      return json({ enqueued: 0, reason: "Sin slots disponibles en el workspace" });
    }

    // ── Seleccionar contactos elegibles del batch ──────────────────
    const retryThreshold = new Date(
      Date.now() - campaign.retry_interval_minutes * 60_000,
    ).toISOString();

    const { data: contacts, error: contactError } = await supabase
      .from("campaign_contacts")
      .select("id, phone, attempts, dynamic_vars")
      .eq("campaign_id", campaign.id)
      .eq("batch_number", batchExec.batch_number)
      .eq("status", "pendiente")
      .lt("attempts", campaign.max_attempts)
      .or(`last_attempt.is.null,last_attempt.lt.${retryThreshold}`)
      .order("last_attempt", { ascending: true, nullsFirst: true })
      .limit(slotsDisponibles);

    if (contactError) {
      console.error(`[ERROR] Batch ${batch_execution_id} — contactos:`, contactError.message);
      return json({ enqueued: 0, error: contactError.message });
    }
    if (!contacts?.length) {
      console.log(`[INFO] Batch ${batch_execution_id}: sin contactos elegibles`);
      return json({ enqueued: 0 });
    }

    // ── Evitar duplicados en la cola ───────────────────────────────
    const { data: alreadyQueued } = await supabase
      .from("call_queue")
      .select("contact_id")
      .eq("campaign_id", campaign.id)
      .in("status", ["queued", "executing"]);

    const queuedSet = new Set((alreadyQueued || []).map((q: any) => q.contact_id));
    const toEnqueue = contacts.filter((c) => !queuedSet.has(c.id));

    if (!toEnqueue.length) {
      console.log(`[INFO] Batch ${batch_execution_id}: todos los elegibles ya están en cola`);
      return json({ enqueued: 0 });
    }

    // ── Insertar en call_queue ─────────────────────────────────────
    const entries = toEnqueue.map((contact) => ({
      campaign_id:    campaign.id,
      contact_id:     contact.id,
      agent_id:       campaign.agents?.id ?? null,
      phone_number:   contact.phone,
      from_number:    workspace.phone_number,
      dynamic_vars:   contact.dynamic_vars || {},
      scheduled_at:   new Date().toISOString(),
      status:         "queued",
      workspace_id:   workspace.id,
      batch_number:   batchExec.batch_number,
      attempt_number: batchExec.attempt,
    }));

    const { error: insertError } = await supabase.from("call_queue").insert(entries);

    if (insertError) {
      console.error(`[ERROR] Batch ${batch_execution_id} — insertar cola:`, insertError.message);
      return json({ enqueued: 0, error: insertError.message });
    }

    console.log(`[INFO] Batch ${batch_execution_id}: ${entries.length} contactos encolados (workspace ${workspace.nombre})`);

    // Disparar execute-queued-calls
    fetch(`${SUPABASE_URL}/functions/v1/execute-queued-calls`, {
      method: "POST",
      headers: {
        "Content-Type":  "application/json",
        "Authorization": `Bearer ${SERVICE_KEY}`,
        "apikey":        SERVICE_KEY,
      },
      body: JSON.stringify({}),
    }).catch((e) => console.error("[ERROR] triggerExecute:", e.message));

    return json({ enqueued: entries.length });
  } catch (e: any) {
    console.error("[ERROR] enqueue-calls:", e.message);
    return json({ error: e.message }, 500);
  }
});

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}
