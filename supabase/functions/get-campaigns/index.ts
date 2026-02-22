// get-campaigns
// Retorna campañas con estadísticas de contactos, llamadas y batch summary
// Mapea estados de DB a los estados que espera la UI
//
// Body: {} (sin parámetros, retorna todas)

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// Mapea estados de la DB al formato que usa la UI actual
const STATE_MAP: Record<string, string> = {
  creada:     "scheduled",   // manual nunca iniciada → aparece en "Programadas"
  activa:     "active",
  pausada:    "paused",
  finalizada: "completed",
};

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    // Traer campañas con datos del agente
    const { data: campaigns, error } = await supabase
      .from("campaigns")
      .select("*, agents(id, retell_agent_id, name)")
      .order("created_at", { ascending: false });

    if (error) throw error;
    if (!campaigns?.length) return json({ campaigns: [] });

    const campaignIds = campaigns.map((c) => c.id);

    // Traer estadísticas via RPC y batch_executions en paralelo
    const [statsRes, batchRes] = await Promise.all([
      supabase.rpc("get_campaign_stats", { p_campaign_ids: campaignIds }),
      supabase
        .from("batch_executions")
        .select("campaign_id, batch_number, attempt, status, workspace_id, workspaces(nombre)")
        .in("campaign_id", campaignIds)
        .order("attempt", { ascending: false }),
    ]);

    // Mapa de estadísticas por campaña
    const statsMap: Record<string, any> = {};
    for (const s of statsRes.data || []) {
      statsMap[s.campaign_id] = s;
    }

    // Dedup batch_executions: solo el attempt más alto por (campaign_id, batch_number)
    const batchMap: Record<string, any[]> = {};
    for (const b of batchRes.data || []) {
      const key = `${b.campaign_id}:${b.batch_number}`;
      if (!batchMap[b.campaign_id]) batchMap[b.campaign_id] = [];

      // Solo añadir si aún no tenemos este batch_number (primer resultado = attempt más alto)
      const existing = batchMap[b.campaign_id].find((x: any) => x.batch_number === b.batch_number);
      if (!existing) {
        batchMap[b.campaign_id].push({
          batch_number:   b.batch_number,
          attempt:        b.attempt,
          status:         b.status,
          workspace_id:   b.workspace_id,
          workspace_name: (b.workspaces as any)?.nombre ?? null,
        });
      }
    }

    // Formatear en el formato que espera la UI
    const formatted = campaigns.map((c) => {
      const s = statsMap[c.id] || {};
      const total   = Number(s.total_contacts  || 0);
      const pending = Number(s.pending_contacts || 0);
      const called  = total - pending;

      return {
        // Campos que usa la UI actual
        id:        c.id,
        name:      c.name,
        agentId:   c.agents?.retell_agent_id ?? null,
        agentName: c.agents?.name ?? "Sin agente",
        status:    STATE_MAP[c.state] ?? "draft",

        // Progreso (la UI usa contacts.length y called)
        contacts: Array(total).fill({}),
        called,

        // Schedule
        schedule: {
          days:           c.active_weekdays ?? [0, 1, 2, 3, 4, 5, 6],
          startDate:      c.start_date ?? null,
          endDate:        c.end_date   ?? null,
          startTime:      c.start_hour,
          endTime:        c.end_hour,
          callsPerMinute: c.max_calls_per_minute,
        },

        // Workspaces
        workspaceIds:   c.workspace_ids ?? [],
        workspaceCount: (c.workspace_ids ?? []).length,
        batchSummary:   batchMap[c.id] ?? [],

        // Campos extra
        description:            c.description,
        maxAttempts:            c.max_attempts,
        retryIntervalMinutes:   c.retry_interval_minutes,
        state:                  c.state,
        createdAt:              c.created_at,
        stats: {
          total,
          pending:         Number(s.pending_contacts    || 0),
          contacted:       Number(s.contacted_contacts  || 0),
          successful:      Number(s.successful_contacts || 0),
          exhausted:       Number(s.exhausted_contacts  || 0),
          totalCalls:      Number(s.total_calls         || 0),
          successfulCalls: Number(s.successful_calls    || 0),
        },
      };
    });

    return json({ campaigns: formatted });
  } catch (e: any) {
    console.error("[ERROR] get-campaigns:", e.message);
    return json({ error: e.message }, 500);
  }
});

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}
