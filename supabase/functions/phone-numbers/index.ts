// phone-numbers
// Acciones: list (desde Retell API), import (guardar en DB), local (leer desde DB)
//
// Body: { action: "list" | "import" | "local", phone_ids?: string[] }

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  try {
    const body = await req.json().catch(() => ({}));
    const action: string = body.action || "local";

    const RETELL_KEY = Deno.env.get("RETELL_API_KEY")!;
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    // ── LOCAL: leer números desde la DB ──────────────────────────
    if (action === "local") {
      const { data, error } = await supabase
        .from("phone_numbers")
        .select("*")
        .eq("deleted", false)
        .order("imported_at", { ascending: false });

      if (error) throw error;

      return json({ phone_numbers: data || [] });
    }

    // ── LIST: traer números desde Retell API ─────────────────────
    if (action === "list") {
      const res = await fetch("https://api.retellai.com/list-phone-numbers", {
        headers: { Authorization: `Bearer ${RETELL_KEY}` },
      });
      if (!res.ok) throw new Error(`Retell API error: ${res.status}`);
      const retellNumbers: any[] = await res.json();

      const { data: imported } = await supabase
        .from("phone_numbers")
        .select("retell_phone_number")
        .eq("deleted", false);
      const importedSet = new Set((imported || []).map((n) => n.retell_phone_number));

      return json({
        phone_numbers: retellNumbers.map((n) => ({
          phone_number:     n.phone_number,
          pretty:           n.phone_number, // Retell devuelve el número ya formateado
          nickname:         n.nickname ?? null,
          already_imported: importedSet.has(n.phone_number),
        })),
      });
    }

    // ── IMPORT: guardar números seleccionados en la DB ───────────
    if (action === "import") {
      const phone_numbers: string[] = body.phone_numbers || [];
      if (!phone_numbers.length) throw new Error("phone_numbers es requerido");

      // Traer todos los números de Retell para obtener los detalles
      const res = await fetch("https://api.retellai.com/list-phone-numbers", {
        headers: { Authorization: `Bearer ${RETELL_KEY}` },
      });
      if (!res.ok) throw new Error(`Retell API error: ${res.status}`);
      const allNumbers: any[] = await res.json();
      const numberMap = new Map(allNumbers.map((n) => [n.phone_number, n]));

      const imported: any[] = [];

      for (const phone of phone_numbers) {
        const retellNum = numberMap.get(phone);
        if (!retellNum) {
          console.warn(`[WARN] Número no encontrado en Retell: ${phone}`);
          continue;
        }

        const { data, error } = await supabase
          .from("phone_numbers")
          .upsert(
            {
              retell_phone_number: retellNum.phone_number,
              pretty:              retellNum.phone_number,
              nickname:            retellNum.nickname ?? null,
              deleted:             false,
            },
            { onConflict: "retell_phone_number" },
          )
          .select()
          .single();

        if (error) {
          console.error(`[ERROR] Número ${phone}:`, error.message);
        } else {
          imported.push(data);
        }
      }

      return json({ imported, count: imported.length });
    }

    throw new Error(`Acción inválida: ${action}`);
  } catch (e: any) {
    console.error("[ERROR] phone-numbers:", e.message);
    return json({ error: e.message }, 400);
  }
});

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}
