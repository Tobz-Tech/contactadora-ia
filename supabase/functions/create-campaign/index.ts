// create-campaign
// Crea una campaña y sus contactos en la DB de forma eficiente (batch insert)
//
// Body:
// {
//   name: string
//   agentRetellId: string        -- retell_agent_id (no el UUID de DB)
//   schedule: {
//     days: number[]             -- 0=Lun..6=Dom
//     startTime: string          -- "HH:MM"
//     endTime: string            -- "HH:MM"
//     callsPerMinute: number
//   }
//   contacts: Array<{ phone: string, name?: string, ...dynamic_vars }>
//   startMode: "manual" | "scheduled"
//   maxAttempts?: number          -- default 3
//   retryIntervalMinutes?: number -- default 60
//   workspaceIds?: string[]       -- UUIDs de workspaces seleccionados
//   fromNumberIds?: string[]      -- UUIDs de phone_numbers (legacy, opcional)
//   description?: string
// }

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const BATCH_SIZE = 100;

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  try {
    const body = await req.json();
    const {
      name,
      agentRetellId,
      schedule,
      contacts = [],
      startMode = "manual",
      maxAttempts = 3,
      retryIntervalMinutes = 60,
      workspaceIds = [],
      fromNumberIds = [],
      description,
    } = body;

    if (!name?.trim())  throw new Error("El nombre de la campaña es requerido");
    if (!agentRetellId) throw new Error("Debe seleccionar un agente");
    if (startMode !== "manual" && !schedule?.startDate)
      throw new Error("Debe configurar la fecha de inicio");

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    // Buscar el agente por su retell_agent_id
    const { data: agent, error: agentError } = await supabase
      .from("agents")
      .select("id")
      .eq("retell_agent_id", agentRetellId)
      .eq("deleted", false)
      .single();

    if (agentError || !agent) {
      throw new Error("Agente no encontrado. Importá el agente primero desde la sección de Agentes.");
    }

    // Determinar si la campaña debe arrancar hoy o en el futuro
    const todayStr = new Date().toISOString().split("T")[0];
    const shouldStartNow =
      startMode === "scheduled" &&
      (!schedule.startDate || schedule.startDate <= todayStr);

    // Crear la campaña
    const { data: campaign, error: campError } = await supabase
      .from("campaigns")
      .insert({
        name:                   name.trim(),
        description:            description?.trim() || null,
        agent_id:               agent.id,
        from_numbers:           fromNumberIds,
        workspace_ids:          workspaceIds,
        max_attempts:           maxAttempts,
        retry_interval_minutes: retryIntervalMinutes,
        start_date:             schedule.startDate   || null,
        end_date:               schedule.endDate     || null,
        start_hour:             schedule.startTime   || "09:00",
        end_hour:               schedule.endTime     || "18:00",
        max_calls_per_minute:   schedule.callsPerMinute,
        // "activa" solo si debe arrancar hoy; "creada" si es futura (el orchestrator la activará)
        state:                  shouldStartNow ? "activa" : "creada",
      })
      .select()
      .single();

    if (campError) throw campError;

    // Distribuir contactos en batches (uno por workspace) de forma aleatoria
    const totalBatches = workspaceIds.length || 1;

    // Aleatorizar orden de contactos para distribución equitativa
    const shuffled = [...contacts].sort(() => Math.random() - 0.5);

    // Insertar contactos en batches de DB
    let insertedCount = 0;
    let skippedCount  = 0;

    if (shuffled.length > 0) {
      for (let i = 0; i < shuffled.length; i += BATCH_SIZE) {
        const dbBatch = shuffled
          .slice(i, i + BATCH_SIZE)
          .map((c: any, localIdx: number) => {
            const globalIdx = i + localIdx;
            const { phone, name: cname, ...rest } = c;
            const phoneStr = String(phone || "").trim();
            if (!phoneStr) return null;

            // Todo lo que no sea phone/name va a dynamic_vars
            const dynamic_vars = Object.keys(rest).length > 0 ? rest : {};

            return {
              campaign_id:  campaign.id,
              phone:        phoneStr,
              name:         cname ? String(cname).trim() : null,
              dynamic_vars,
              batch_number: (globalIdx % totalBatches) + 1,
            };
          })
          .filter(Boolean);

        if (!dbBatch.length) continue;

        const { error: batchError, count } = await supabase
          .from("campaign_contacts")
          .insert(dbBatch)
          .select("id", { count: "exact" });

        if (batchError) {
          console.error(`[ERROR] Batch ${i}:`, batchError.message);
          skippedCount += dbBatch.length;
        } else {
          insertedCount += count ?? dbBatch.length;
        }
      }
    }

    console.log(`[INFO] Campaña "${name}" creada. Contactos: ${insertedCount} insertados, ${skippedCount} con error. Workspaces: ${workspaceIds.length}`);

    // Solo encolar si la campaña arranca hoy (no para fechas futuras)
    if (shouldStartNow && insertedCount > 0) {
      await enqueueAndFill(supabase, campaign.id, agent.id, workspaceIds);
    }

    return json({
      campaign,
      contacts_inserted: insertedCount,
      contacts_skipped:  skippedCount,
    });
  } catch (e: any) {
    console.error("[ERROR] create-campaign:", e.message);
    return json({ error: e.message }, 400);
  }
});

// Encola todos los contactos en call_queue y dispara fill por workspace
async function enqueueAndFill(
  supabase: ReturnType<typeof createClient>,
  campaignId: string,
  agentId: string,
  workspaceIds: string[],
) {
  const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
  const SERVICE_KEY  = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

  // Obtener todos los contactos recién insertados
  const { data: contacts } = await supabase
    .from("campaign_contacts")
    .select("id, phone, dynamic_vars")
    .eq("campaign_id", campaignId)
    .eq("status", "pendiente");

  if (!contacts?.length) return;

  const now = new Date().toISOString();
  const ENQUEUE_BATCH = 500;

  for (let i = 0; i < contacts.length; i += ENQUEUE_BATCH) {
    const batch = contacts.slice(i, i + ENQUEUE_BATCH).map((c) => ({
      campaign_id:  campaignId,
      contact_id:   c.id,
      agent_id:     agentId,
      phone_number: c.phone,
      dynamic_vars: c.dynamic_vars || {},
      status:       "queued",
      scheduled_at: now,
    }));
    await supabase.from("call_queue").insert(batch);
  }

  // Crear batch_executions para tracking en UI
  const batchInserts = workspaceIds.map((wsId, idx) => ({
    campaign_id:    campaignId,
    batch_number:   idx + 1,
    attempt:        1,
    workspace_id:   wsId,
    status:         "in_progress",
    total_contacts: Math.ceil(contacts.length / (workspaceIds.length || 1)),
    started_at:     now,
  }));
  if (batchInserts.length > 0) {
    await supabase.from("batch_executions").insert(batchInserts);
  }

  // Disparar fill inmediato en cada workspace
  for (const wsId of workspaceIds) {
    fetch(`${SUPABASE_URL}/functions/v1/fill-workspace-slots`, {
      method:  "POST",
      headers: {
        "Content-Type":  "application/json",
        "Authorization": `Bearer ${SERVICE_KEY}`,
        "apikey":        SERVICE_KEY,
      },
      body: JSON.stringify({ workspace_id: wsId }),
    }).catch((e) => console.error(`[create-campaign] fill WS ${wsId}:`, e.message));
  }

  console.log(`[INFO] ${contacts.length} contactos encolados en call_queue, fill disparado en ${workspaceIds.length} workspace(s)`);
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}
