// campaign-action
// Controla el ciclo de vida de las campañas
//
// Body: { action: "start" | "pause" | "resume" | "finish" | "delete", campaign_id: string }
//
// Transiciones:
//   start   → creada  → activa    (bulk enqueue en call_queue + batch_executions + fill slots)
//   pause   → activa  → pausada
//   resume  → pausada → activa    (fill slots inmediato)
//   finish  → *       → finalizada
//   delete  → elimina campaña

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const BATCH_SIZE = 500; // Contactos por insert batch en call_queue

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  try {
    const { action, campaign_id } = await req.json();

    if (!action)      throw new Error("action es requerido");
    if (!campaign_id) throw new Error("campaign_id es requerido");

    const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
    const SERVICE_KEY  = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase     = createClient(SUPABASE_URL, SERVICE_KEY);

    const { data: campaign, error: fetchError } = await supabase
      .from("campaigns")
      .select("id, name, state, workspace_ids, max_attempts, agent_id")
      .eq("id", campaign_id)
      .single();

    if (fetchError || !campaign) throw new Error("Campaña no encontrada");

    console.log(`[campaign-action] "${action}" sobre "${campaign.name}" (${campaign.state})`);

    switch (action) {

      // ── START ──────────────────────────────────────────────────────
      case "start": {
        if (campaign.state !== "creada") {
          throw new Error(`No se puede iniciar una campaña en estado "${campaign.state}"`);
        }

        await supabase
          .from("campaigns")
          .update({ state: "activa" })
          .eq("id", campaign_id);

        // Crear batch_executions por workspace (para tracking/display en UI)
        await createBatchExecutions(supabase, campaign);

        // Bulk enqueue: insertar TODOS los contactos pendientes en call_queue
        await bulkEnqueueContacts(supabase, campaign);

        // Disparar fill inmediato en todos los workspaces
        triggerFillAll(SUPABASE_URL, SERVICE_KEY, campaign.workspace_ids ?? []);

        break;
      }

      // ── RESUME ────────────────────────────────────────────────────
      case "resume": {
        if (campaign.state !== "pausada") {
          throw new Error(`No se puede reanudar una campaña en estado "${campaign.state}"`);
        }

        await supabase
          .from("campaigns")
          .update({ state: "activa" })
          .eq("id", campaign_id);

        // Los contactos "pendiente" ya están en call_queue (con status "queued")
        // o hay que re-encolar los que quedaron sin queue tras la pausa
        await reEnqueuePendingContacts(supabase, campaign);

        // Disparar fill inmediato
        triggerFillAll(SUPABASE_URL, SERVICE_KEY, campaign.workspace_ids ?? []);

        break;
      }

      // ── PAUSE ─────────────────────────────────────────────────────
      case "pause": {
        if (campaign.state !== "activa") {
          throw new Error(`No se puede pausar una campaña en estado "${campaign.state}"`);
        }

        await supabase
          .from("campaigns")
          .update({ state: "pausada" })
          .eq("id", campaign_id);

        // Las llamadas in_progress siguen hasta que terminen (el webhook maneja el resultado)
        // Las queued se marcan como cancelled para no procesar nuevas
        await supabase
          .from("call_queue")
          .update({ status: "cancelled" })
          .eq("campaign_id", campaign_id)
          .eq("status", "queued");

        break;
      }

      // ── FINISH ────────────────────────────────────────────────────
      case "finish": {
        await supabase
          .from("campaigns")
          .update({ state: "finalizada" })
          .eq("id", campaign_id);

        await Promise.all([
          supabase
            .from("call_queue")
            .update({ status: "cancelled" })
            .eq("campaign_id", campaign_id)
            .in("status", ["queued"]),
          supabase
            .from("batch_executions")
            .update({ status: "completed", finished_at: new Date().toISOString() })
            .eq("campaign_id", campaign_id)
            .in("status", ["queued", "in_progress", "waiting_retry"]),
        ]);

        break;
      }

      // ── DELETE ────────────────────────────────────────────────────
      case "delete": {
        // ON DELETE CASCADE borra campaign_contacts, call_queue, batch_executions
        await supabase
          .from("campaigns")
          .delete()
          .eq("id", campaign_id);
        break;
      }

      default:
        throw new Error(`Acción inválida: ${action}`);
    }

    return json({ success: true, action, campaign_id });

  } catch (e: any) {
    console.error("[campaign-action] Error:", e.message);
    return json({ error: e.message }, 400);
  }
});

// ── Bulk enqueue: inserta todos los contactos pendientes en call_queue ────
async function bulkEnqueueContacts(
  supabase: ReturnType<typeof createClient>,
  campaign: { id: string; agent_id: string | null },
) {
  // Verificar que no haya ya entradas activas en la cola (evitar duplicados en restart)
  const { count: existingCount } = await supabase
    .from("call_queue")
    .select("id", { count: "exact", head: true })
    .eq("campaign_id", campaign.id)
    .in("status", ["queued", "in_progress"]);

  if ((existingCount ?? 0) > 0) {
    console.log(`[campaign-action] call_queue ya tiene ${existingCount} entradas activas, skip enqueue`);
    return;
  }

  // Obtener todos los contactos pendientes
  const { data: contacts, error } = await supabase
    .from("campaign_contacts")
    .select("id, phone, dynamic_vars")
    .eq("campaign_id", campaign.id)
    .eq("status", "pendiente");

  if (error || !contacts?.length) {
    console.log(`[campaign-action] Sin contactos pendientes para encolar`);
    return;
  }

  const now = new Date().toISOString();

  // Insertar en batches de BATCH_SIZE para no superar límites de payload
  for (let i = 0; i < contacts.length; i += BATCH_SIZE) {
    const batch = contacts.slice(i, i + BATCH_SIZE).map((c) => ({
      campaign_id:  campaign.id,
      contact_id:   c.id,
      agent_id:     campaign.agent_id,
      phone_number: c.phone,
      dynamic_vars: c.dynamic_vars || {},
      status:       "queued",
      scheduled_at: now,
    }));

    const { error: insertErr } = await supabase.from("call_queue").insert(batch);
    if (insertErr) {
      console.error(`[campaign-action] Error encolando batch ${i}:`, insertErr.message);
    }
  }

  console.log(`[campaign-action] ${contacts.length} contactos encolados en call_queue`);
}

// ── Re-encola contactos pendientes que no están en call_queue (para resume) ─
async function reEnqueuePendingContacts(
  supabase: ReturnType<typeof createClient>,
  campaign: { id: string; agent_id: string | null },
) {
  // Igual que bulkEnqueue: si ya hay activos en la cola, no re-insertar
  const { count: existingCount } = await supabase
    .from("call_queue")
    .select("id", { count: "exact", head: true })
    .eq("campaign_id", campaign.id)
    .in("status", ["queued", "in_progress"]);

  if ((existingCount ?? 0) > 0) {
    console.log(`[campaign-action] Resume: ${existingCount} entradas ya en cola`);
    return;
  }

  await bulkEnqueueContacts(supabase, campaign);
}

// ── Crea batch_executions por workspace (solo para display/tracking) ──────
async function createBatchExecutions(
  supabase: ReturnType<typeof createClient>,
  campaign: { id: string; workspace_ids: string[] | null; max_attempts: number },
) {
  const workspaceIds = campaign.workspace_ids ?? [];
  if (workspaceIds.length === 0) return;

  const { count: existingCount } = await supabase
    .from("batch_executions")
    .select("id", { count: "exact", head: true })
    .eq("campaign_id", campaign.id);

  if ((existingCount ?? 0) > 0) {
    console.log(`[campaign-action] batch_executions ya existen, skip`);
    return;
  }

  const { data: totalContactsRes } = await supabase
    .from("campaign_contacts")
    .select("id", { count: "exact", head: true })
    .eq("campaign_id", campaign.id)
    .eq("status", "pendiente");

  const totalContacts = (totalContactsRes as any)?.length ?? 0;

  const inserts = workspaceIds.map((wsId, idx) => ({
    campaign_id:    campaign.id,
    batch_number:   idx + 1,
    attempt:        1,
    workspace_id:   wsId,
    status:         "in_progress",
    total_contacts: Math.ceil(totalContacts / workspaceIds.length),
    started_at:     new Date().toISOString(),
  }));

  const { error } = await supabase.from("batch_executions").insert(inserts);
  if (error) {
    console.error(`[campaign-action] Error creando batch_executions:`, error.message);
  } else {
    console.log(`[campaign-action] ${inserts.length} batch_executions creados`);
  }
}

// ── Dispara fill-workspace-slots para todos los workspaces (no bloqueante) ─
function triggerFillAll(supabaseUrl: string, serviceKey: string, workspaceIds: string[]) {
  for (const wsId of workspaceIds) {
    fetch(`${supabaseUrl}/functions/v1/fill-workspace-slots`, {
      method:  "POST",
      headers: {
        "Content-Type":  "application/json",
        "Authorization": `Bearer ${serviceKey}`,
        "apikey":        serviceKey,
      },
      body: JSON.stringify({ workspace_id: wsId }),
    }).catch((e) => console.error(`[campaign-action] fill error WS ${wsId}:`, e.message));
  }
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}
