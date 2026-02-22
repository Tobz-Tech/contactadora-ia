// get-analytics
// Devuelve KPIs, series temporales, agrupaciones y lista paginada de llamadas.
//
// Body: { date_from?, date_to?, campaign_id?, campaign_ids?, result?, page?, page_size? }

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const DAYS_ES = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  try {
    const body = await req.json().catch(() => ({}));
    const {
      date_from,
      date_to,
      campaign_id,
      campaign_ids,  // array para multiselect
      result,        // filtro por resultado
      page      = 1,
      page_size = 50,
    } = body;

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    // Fecha fin inclusiva
    const dateToExclusive = date_to
      ? (() => { const d = new Date(date_to); d.setDate(d.getDate() + 1); return d.toISOString(); })()
      : undefined;

    // Unificar filtro de campañas
    const campaignFilter: string[] = campaign_ids?.length
      ? campaign_ids
      : campaign_id ? [campaign_id] : [];

    const applyFilters = (q: any) => {
      if (date_from)                 q = q.gte("started_at", date_from);
      if (dateToExclusive)           q = q.lt("started_at", dateToExclusive);
      if (campaignFilter.length === 1) q = q.eq("campaign_id", campaignFilter[0]);
      else if (campaignFilter.length > 1) q = q.in("campaign_id", campaignFilter);
      if (result)                    q = q.eq("result", result);
      return q;
    };

    // ── 1. Lista paginada ──────────────────────────────────────────────
    const offset = (page - 1) * page_size;
    let listQuery = supabase
      .from("conversations")
      .select(
        "id, retell_call_id, to_number, started_at, ended_at, duration_ms, status, result, disconnection_reason, summary, analysis_json, campaigns(name)",
        { count: "exact" },
      )
      .order("started_at", { ascending: false })
      .range(offset, offset + page_size - 1);

    listQuery = applyFilters(listQuery);
    const { data: calls, count, error: listErr } = await listQuery;
    if (listErr) throw listErr;

    // ── 2. Todos los registros para KPIs y gráficos ────────────────────
    let allQuery = supabase
      .from("conversations")
      .select("started_at, duration_ms, result, disconnection_reason, campaign_id, campaigns(name)");
    allQuery = applyFilters(allQuery);
    const { data: allCalls } = await allQuery;

    // ── KPIs ───────────────────────────────────────────────────────────
    const total_calls = allCalls?.length ?? 0;

    const answered  = allCalls?.filter((c: any) =>
      ["user_hangup", "agent_hangup"].includes(c.disconnection_reason),
    ).length ?? 0;

    const successful = allCalls?.filter((c: any) => c.result === "successful").length ?? 0;

    const no_answer  = allCalls?.filter((c: any) =>
      c.disconnection_reason === "dial_no_answer",
    ).length ?? 0;

    const voicemail  = allCalls?.filter((c: any) =>
      c.disconnection_reason === "voicemail",
    ).length ?? 0;

    const durations = (allCalls ?? [])
      .filter((c: any) => c.duration_ms)
      .map((c: any) => c.duration_ms as number);
    const avg_duration_ms = durations.length
      ? durations.reduce((a, b) => a + b, 0) / durations.length
      : 0;

    // ── Serie temporal por día ──────────────────────────────────────────
    const byDayMap: Record<string, { total: number; successful: number }> = {};
    for (const c of allCalls ?? []) {
      if (!c.started_at) continue;
      const day = (c.started_at as string).substring(0, 10);
      if (!byDayMap[day]) byDayMap[day] = { total: 0, successful: 0 };
      byDayMap[day].total++;
      if (c.result === "successful") byDayMap[day].successful++;
    }
    const by_day = Object.entries(byDayMap)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, v]) => ({ date, ...v }));

    // ── Agrupación por resultado ────────────────────────────────────────
    const resultMap: Record<string, number> = {};
    for (const c of allCalls ?? []) {
      const r = (c.result as string) ?? "unknown";
      resultMap[r] = (resultMap[r] ?? 0) + 1;
    }
    const by_result = Object.entries(resultMap).map(([result, count]) => ({ result, count }));

    // ── Por hora del día (Argentina UTC-3) ──────────────────────────────
    const byHourMap: Record<number, number> = {};
    for (const c of allCalls ?? []) {
      if (!c.started_at) continue;
      const utcHour = new Date(c.started_at).getUTCHours();
      const baHour  = (utcHour - 3 + 24) % 24;
      byHourMap[baHour] = (byHourMap[baHour] ?? 0) + 1;
    }
    const by_hour = Array.from({ length: 24 }, (_, h) => ({
      hour:  h,
      label: `${String(h).padStart(2, "0")}h`,
      count: byHourMap[h] ?? 0,
    }));

    // ── Tasa de éxito por campaña ───────────────────────────────────────
    const campaignStatsMap: Record<string, { name: string; total: number; successful: number }> = {};
    for (const c of allCalls ?? []) {
      const cid   = (c.campaign_id as string) ?? "unknown";
      const cname = (c.campaigns as any)?.name ?? cid;
      if (!campaignStatsMap[cid]) campaignStatsMap[cid] = { name: cname, total: 0, successful: 0 };
      campaignStatsMap[cid].total++;
      if (c.result === "successful") campaignStatsMap[cid].successful++;
    }
    const by_campaign = Object.values(campaignStatsMap)
      .map((cs) => ({
        name:       cs.name,
        total:      cs.total,
        successful: cs.successful,
        rate:       cs.total ? Math.round((cs.successful / cs.total) * 100) : 0,
      }))
      .sort((a, b) => b.rate - a.rate);

    // ── Motivos de desconexión ──────────────────────────────────────────
    const disconnMap: Record<string, number> = {};
    for (const c of allCalls ?? []) {
      const r = (c.disconnection_reason as string) ?? "unknown";
      disconnMap[r] = (disconnMap[r] ?? 0) + 1;
    }
    const by_disconnection = Object.entries(disconnMap)
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count);

    // ── Tasa de éxito por día de la semana (Argentina UTC-3) ────────────
    const byWeekdayMap: Record<number, { total: number; successful: number }> = {};
    for (const c of allCalls ?? []) {
      if (!c.started_at) continue;
      const baDate = new Date(new Date(c.started_at).getTime() - 3 * 60 * 60 * 1000);
      const appDay = (baDate.getDay() + 6) % 7; // 0=Lun ... 6=Dom
      if (!byWeekdayMap[appDay]) byWeekdayMap[appDay] = { total: 0, successful: 0 };
      byWeekdayMap[appDay].total++;
      if (c.result === "successful") byWeekdayMap[appDay].successful++;
    }
    const by_weekday = Array.from({ length: 7 }, (_, d) => ({
      day:        DAYS_ES[d],
      total:      byWeekdayMap[d]?.total      ?? 0,
      successful: byWeekdayMap[d]?.successful ?? 0,
      rate:       byWeekdayMap[d]?.total
        ? Math.round((byWeekdayMap[d].successful / byWeekdayMap[d].total) * 100)
        : 0,
    }));

    // ── Formatear llamadas ──────────────────────────────────────────────
    const formatted_calls = (calls ?? []).map((c: any) => ({
      id:                   c.id,
      to_number:            c.to_number,
      campaign_name:        (c.campaigns as any)?.name ?? "—",
      started_at:           c.started_at,
      ended_at:             c.ended_at,
      duration_ms:          c.duration_ms,
      status:               c.status,
      result:               c.result ?? "unknown",
      disconnection_reason: c.disconnection_reason,
      summary:              c.summary,
      sentiment:            (c.analysis_json as any)?.user_sentiment ?? null,
    }));

    return json({
      kpis: {
        total_calls,
        answered,
        successful,
        no_answer,
        voicemail,
        avg_duration_seconds: Math.round(avg_duration_ms / 1000),
        answer_rate:    total_calls ? Math.round((answered   / total_calls) * 100) : 0,
        success_rate:   total_calls ? Math.round((successful / total_calls) * 100) : 0,
        no_answer_rate: total_calls ? Math.round((no_answer  / total_calls) * 100) : 0,
        voicemail_rate: total_calls ? Math.round((voicemail  / total_calls) * 100) : 0,
      },
      by_day,
      by_result,
      by_hour,
      by_campaign,
      by_disconnection,
      by_weekday,
      calls: formatted_calls,
      total: count ?? 0,
    });
  } catch (e: any) {
    console.error("[ERROR] get-analytics:", e.message);
    return json({ error: e.message }, 500);
  }
});

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}
