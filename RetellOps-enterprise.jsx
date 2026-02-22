import { useState, useRef, useEffect } from "react";

// ─── SUPABASE CONFIG ──────────────────────────────────────────────────────────
const SUPABASE_URL     = "https://srofwpwxscrgsvosutbk.supabase.co";
const SUPABASE_ANON_KEY = ""; // → Supabase → Settings → API → anon/public key

async function callEdge(fn, body) {
  const res = await fetch(`${SUPABASE_URL}/functions/v1/${fn}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Error ${res.status} en ${fn}`);
  }
  return res.json();
}


// ─── UTILS ────────────────────────────────────────────────────────────────────
function parseCSV(text) {
  const lines = text.trim().split("\n");
  if (lines.length < 2) return [];
  const headers = lines[0].split(",").map((h) =>
    h.trim().toLowerCase().replace(/\s+/g, "_").replace(/[^a-z0-9_]/g, "")
  );
  return lines.slice(1).map((line) => {
    const values = line.split(",").map((v) => v.trim().replace(/^"|"$/g, ""));
    const obj = {};
    headers.forEach((h, i) => { obj[h] = values[i] || ""; });
    return obj;
  }).filter((r) => Object.values(r).some((v) => v));
}

const STATUS = {
  draft:     { label: "Borrador",    dot: "#94a3b8", text: "#64748b",  bg: "#f1f5f9" },
  active:    { label: "Activa",      dot: "#10b981", text: "#059669",  bg: "#ecfdf5" },
  paused:    { label: "Pausada",     dot: "#f59e0b", text: "#d97706",  bg: "#fffbeb" },
  scheduled: { label: "Programada",  dot: "#3b82f6", text: "#2563eb",  bg: "#eff6ff" },
  completed: { label: "Completada",  dot: "#8b5cf6", text: "#7c3aed",  bg: "#f5f3ff" },
};

const DAYS_SHORT = ["Lun","Mar","Mié","Jue","Vie","Sáb","Dom"];
const DAYS_FULL  = ["Lunes","Martes","Miércoles","Jueves","Viernes","Sábado","Domingo"];

// ─── SVG ICONS ────────────────────────────────────────────────────────────────
function Ico({ name, size = 16 }) {
  const paths = {
    phone:    <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07A19.5 19.5 0 0 1 4.69 13a19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 3.6 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/>,
    upload:   <><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></>,
    play:     <polygon points="5 3 19 12 5 21 5 3"/>,
    pause:    <><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></>,
    plus:     <><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></>,
    check:    <polyline points="20 6 9 17 4 12"/>,
    x:        <><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></>,
    trash:    <><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></>,
    refresh:  <><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></>,
    settings: <><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></>,
    users:    <><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></>,
    clock:    <><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></>,
    agent:    <><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></>,
    grid:     <><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></>,
    list:     <><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></>,
    chevronR: <polyline points="9 18 15 12 9 6"/>,
    chevronD: <polyline points="6 9 12 15 18 9"/>,
    building: <><rect x="2" y="3" width="20" height="18"/><path d="M8 21V12h8v9"/><path d="M7 7h2v2H7zM11 7h2v2h-2zM15 7h2v2h-2zM7 3v4M17 3v4"/></>,
    flag:     <><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></>,
  };
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      {paths[name]}
    </svg>
  );
}

// ─── BASE COMPONENTS ──────────────────────────────────────────────────────────

function Badge({ status }) {
  const s = STATUS[status] || STATUS.draft;
  return (
    <span style={{
      display: "inline-flex", alignItems: "center", gap: 5,
      padding: "3px 9px", borderRadius: 20,
      background: s.bg, color: s.text,
      fontSize: 11, fontWeight: 600, letterSpacing: "0.02em",
      fontFamily: "'DM Sans', sans-serif",
    }}>
      <span style={{ width: 6, height: 6, borderRadius: "50%", background: s.dot, display: "inline-block" }} />
      {s.label}
    </span>
  );
}

function Btn({ children, variant = "primary", icon, loading, size = "md", ...props }) {
  const base = {
    display: "inline-flex", alignItems: "center", justifyContent: "center",
    gap: 6, cursor: props.disabled ? "not-allowed" : "pointer",
    opacity: props.disabled ? 0.45 : 1, border: "none",
    fontFamily: "'DM Sans', sans-serif", fontWeight: 600,
    transition: "all 0.15s ease", outline: "none",
    whiteSpace: "nowrap",
  };
  const sizes = {
    sm: { padding: "5px 12px", fontSize: 12, borderRadius: 6 },
    md: { padding: "8px 16px", fontSize: 13, borderRadius: 7 },
    lg: { padding: "11px 22px", fontSize: 14, borderRadius: 8 },
  };
  const variants = {
    primary:  { background: "#1e40af", color: "#fff", boxShadow: "0 1px 3px rgba(30,64,175,0.3)" },
    secondary:{ background: "#fff", color: "#1e40af", border: "1px solid #bfdbfe" },
    ghost:    { background: "transparent", color: "#64748b", border: "1px solid #e2e8f0" },
    danger:   { background: "#fff", color: "#dc2626", border: "1px solid #fecaca" },
    warning:  { background: "#fff", color: "#d97706", border: "1px solid #fde68a" },
    success:  { background: "#fff", color: "#059669", border: "1px solid #a7f3d0" },
  };
  return (
    <button {...props} style={{ ...base, ...sizes[size], ...variants[variant], ...(props.style || {}) }}>
      {loading
        ? <span style={{ width: 13, height: 13, border: "2px solid currentColor", borderTopColor: "transparent", borderRadius: "50%", animation: "spin .7s linear infinite", display: "inline-block" }} />
        : icon && <span style={{ display: "flex", alignItems: "center" }}>{icon}</span>
      }
      {children}
    </button>
  );
}

function Card({ children, style }) {
  return (
    <div style={{
      background: "#fff", borderRadius: 10,
      border: "1px solid #e2e8f0",
      boxShadow: "0 1px 4px rgba(0,0,0,0.04), 0 1px 2px rgba(0,0,0,0.04)",
      ...style,
    }}>
      {children}
    </div>
  );
}

function Label({ children }) {
  return (
    <label style={{
      display: "block", marginBottom: 5,
      fontSize: 12, fontWeight: 600, color: "#374151",
      fontFamily: "'DM Sans', sans-serif", letterSpacing: "0.01em",
    }}>{children}</label>
  );
}

function Input({ label, ...props }) {
  const [focused, setFocused] = useState(false);
  return (
    <div style={{ marginBottom: 16 }}>
      {label && <Label>{label}</Label>}
      <input {...props}
        onFocus={(e) => { setFocused(true); props.onFocus?.(e); }}
        onBlur={(e) => { setFocused(false); props.onBlur?.(e); }}
        style={{
          width: "100%", boxSizing: "border-box",
          background: "#fff", border: `1.5px solid ${focused ? "#3b82f6" : "#d1d5db"}`,
          borderRadius: 7, padding: "9px 12px",
          color: "#111827", fontSize: 13, fontFamily: "'DM Sans', sans-serif",
          outline: "none", transition: "border-color 0.15s",
          boxShadow: focused ? "0 0 0 3px rgba(59,130,246,0.1)" : "none",
          ...(props.style || {}),
        }}
      />
    </div>
  );
}

function Select({ label, options, ...props }) {
  return (
    <div style={{ marginBottom: 16 }}>
      {label && <Label>{label}</Label>}
      <select {...props} style={{
        width: "100%", background: "#fff", border: "1.5px solid #d1d5db",
        borderRadius: 7, padding: "9px 12px", color: "#111827",
        fontSize: 13, fontFamily: "'DM Sans', sans-serif", outline: "none", cursor: "pointer",
        ...(props.style || {}),
      }}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </div>
  );
}

function Toast({ msg, type, onClose }) {
  if (!msg) return null;
  const cfg = {
    success: { bg: "#f0fdf4", border: "#86efac", icon: "✓", color: "#166534" },
    error:   { bg: "#fef2f2", border: "#fca5a5", icon: "✕", color: "#991b1b" },
    info:    { bg: "#eff6ff", border: "#93c5fd", icon: "i", color: "#1e40af" },
  }[type] || { bg: "#f8fafc", border: "#cbd5e1", icon: "i", color: "#334155" };
  return (
    <div style={{
      position: "fixed", bottom: 24, right: 24, zIndex: 9999,
      background: cfg.bg, border: `1px solid ${cfg.border}`,
      borderRadius: 9, padding: "12px 16px",
      display: "flex", alignItems: "center", gap: 10,
      fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: cfg.color,
      boxShadow: "0 8px 24px rgba(0,0,0,0.1)", maxWidth: 320,
    }}>
      <span style={{ width: 20, height: 20, borderRadius: "50%", background: cfg.border, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, fontWeight: 700, flexShrink: 0 }}>{cfg.icon}</span>
      <span style={{ flex: 1, lineHeight: 1.4 }}>{msg}</span>
      <button onClick={onClose} style={{ background: "none", border: "none", cursor: "pointer", color: cfg.color, opacity: 0.6, padding: 2, display: "flex" }}>
        <Ico name="x" size={14} />
      </button>
    </div>
  );
}

function Modal({ open, onClose, title, subtitle, children, width = 540 }) {
  if (!open) return null;
  return (
    <div style={{
      position: "fixed", inset: 0, zIndex: 1000,
      display: "flex", alignItems: "center", justifyContent: "center",
      background: "rgba(15,23,42,0.4)", backdropFilter: "blur(3px)",
    }} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div style={{
        background: "#fff", borderRadius: 12,
        width: "92%", maxWidth: width, maxHeight: "90vh",
        display: "flex", flexDirection: "column",
        boxShadow: "0 24px 64px rgba(0,0,0,0.15), 0 0 0 1px rgba(0,0,0,0.05)",
        overflow: "hidden",
      }}>
        <div style={{
          padding: "20px 24px 18px", borderBottom: "1px solid #f1f5f9",
          display: "flex", alignItems: "flex-start", justifyContent: "space-between",
        }}>
          <div>
            <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: "#0f172a", fontFamily: "'DM Sans', sans-serif" }}>{title}</h3>
            {subtitle && <p style={{ margin: "3px 0 0", fontSize: 12, color: "#94a3b8", fontFamily: "'DM Sans', sans-serif" }}>{subtitle}</p>}
          </div>
          <button onClick={onClose} style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 6, padding: 6, cursor: "pointer", color: "#64748b", display: "flex", marginTop: 2 }}>
            <Ico name="x" size={14} />
          </button>
        </div>
        <div style={{ padding: 24, overflowY: "auto" }}>{children}</div>
      </div>
    </div>
  );
}

// ─── STEP INDICATOR ───────────────────────────────────────────────────────────
function StepBar({ steps, current }) {
  return (
    <div style={{ display: "flex", alignItems: "center", marginBottom: 28, gap: 0 }}>
      {steps.map((s, i) => (
        <div key={s} style={{ display: "flex", alignItems: "center", flex: i < steps.length - 1 ? "1" : "none" }}>
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 5 }}>
            <div style={{
              width: 28, height: 28, borderRadius: "50%",
              display: "flex", alignItems: "center", justifyContent: "center",
              background: i < current ? "#1e40af" : i === current ? "#eff6ff" : "#f8fafc",
              border: `2px solid ${i <= current ? "#1e40af" : "#e2e8f0"}`,
              fontSize: 11, fontWeight: 700, color: i < current ? "#fff" : i === current ? "#1e40af" : "#94a3b8",
              fontFamily: "'DM Sans', sans-serif",
            }}>
              {i < current ? <Ico name="check" size={12} /> : i + 1}
            </div>
            <span style={{ fontSize: 10, fontWeight: 600, color: i === current ? "#1e40af" : "#94a3b8", fontFamily: "'DM Sans', sans-serif", letterSpacing: "0.02em", whiteSpace: "nowrap" }}>{s}</span>
          </div>
          {i < steps.length - 1 && (
            <div style={{ flex: 1, height: 2, background: i < current ? "#1e40af" : "#e2e8f0", margin: "0 8px", marginTop: -18 }} />
          )}
        </div>
      ))}
    </div>
  );
}

// ─── CSV PREVIEW ──────────────────────────────────────────────────────────────
function CSVTable({ rows }) {
  if (!rows.length) return null;
  const cols = Object.keys(rows[0]);
  return (
    <div style={{ border: "1px solid #e2e8f0", borderRadius: 8, overflow: "hidden", marginTop: 14 }}>
      <div style={{ overflowX: "auto", maxHeight: 220 }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
          <thead>
            <tr style={{ background: "#f8fafc" }}>
              {cols.map((c) => (
                <th key={c} style={{ padding: "8px 12px", textAlign: "left", fontSize: 11, fontWeight: 700, color: "#475569", borderBottom: "1px solid #e2e8f0", fontFamily: "'DM Sans', sans-serif", whiteSpace: "nowrap", letterSpacing: "0.02em" }}>
                  {c.replace(/_/g, " ").toUpperCase()}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 7).map((row, i) => (
              <tr key={i} style={{ background: i % 2 === 0 ? "#fff" : "#fafafa", borderBottom: "1px solid #f1f5f9" }}>
                {cols.map((c) => (
                  <td key={c} style={{ padding: "7px 12px", color: "#374151", fontFamily: "'DM Sans', sans-serif", whiteSpace: "nowrap" }}>{row[c] || "—"}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > 7 && (
        <div style={{ padding: "8px 12px", background: "#f8fafc", borderTop: "1px solid #e2e8f0", fontSize: 11, color: "#94a3b8", fontFamily: "'DM Sans', sans-serif" }}>
          Mostrando 7 de {rows.length} filas
        </div>
      )}
    </div>
  );
}

// ─── SCHEDULE PICKER ─────────────────────────────────────────────────────────
function SchedulePicker({ value, onChange }) {
  const toggle = (i) => {
    const days = value.days.includes(i) ? value.days.filter((d) => d !== i) : [...value.days, i];
    onChange({ ...value, days });
  };
  return (
    <div>
      <Label>Días de operación</Label>
      <div style={{ display: "flex", gap: 6, marginBottom: 18, flexWrap: "wrap" }}>
        {DAYS_SHORT.map((d, i) => (
          <button key={d} onClick={() => toggle(i)} style={{
            width: 44, height: 36, borderRadius: 7, border: "1.5px solid",
            fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 600, cursor: "pointer",
            background: value.days.includes(i) ? "#1e40af" : "#fff",
            color: value.days.includes(i) ? "#fff" : "#64748b",
            borderColor: value.days.includes(i) ? "#1e40af" : "#d1d5db",
            transition: "all 0.15s",
          }}>{d}</button>
        ))}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <div>
          <Label>Hora de inicio</Label>
          <input type="time" value={value.startTime}
            onChange={(e) => onChange({ ...value, startTime: e.target.value })}
            style={{ width: "100%", boxSizing: "border-box", background: "#fff", border: "1.5px solid #d1d5db", borderRadius: 7, padding: "9px 12px", color: "#111827", fontSize: 13, fontFamily: "'DM Sans', sans-serif", outline: "none" }}
          />
        </div>
        <div>
          <Label>Hora de fin</Label>
          <input type="time" value={value.endTime}
            onChange={(e) => onChange({ ...value, endTime: e.target.value })}
            style={{ width: "100%", boxSizing: "border-box", background: "#fff", border: "1.5px solid #d1d5db", borderRadius: 7, padding: "9px 12px", color: "#111827", fontSize: 13, fontFamily: "'DM Sans', sans-serif", outline: "none" }}
          />
        </div>
      </div>
      <div style={{ marginTop: 12 }}>
        <Label>Llamadas por minuto (velocidad)</Label>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <input type="range" min={1} max={20} value={value.callsPerMinute}
            onChange={(e) => onChange({ ...value, callsPerMinute: +e.target.value })}
            style={{ flex: 1, accentColor: "#1e40af" }}
          />
          <span style={{ minWidth: 36, textAlign: "center", fontSize: 14, fontWeight: 700, color: "#1e40af", fontFamily: "'DM Sans', sans-serif" }}>{value.callsPerMinute}</span>
        </div>
        <p style={{ margin: "4px 0 0", fontSize: 11, color: "#94a3b8", fontFamily: "'DM Sans', sans-serif" }}>
          Estimado: ~{value.callsPerMinute * 60} llamadas/hora
        </p>
      </div>
    </div>
  );
}

// ─── CAMPAIGN CARD ────────────────────────────────────────────────────────────
function CampaignCard({ c, agents, onAction }) {
  const agent = agents.find((a) => a.agent_id === c.agentId);
  const pct = c.contacts.length ? Math.round((c.called / c.contacts.length) * 100) : 0;
  const days = c.schedule?.days?.map((d) => DAYS_SHORT[d]).join(" · ") || "—";

  return (
    <Card style={{ padding: 0, overflow: "hidden", transition: "box-shadow 0.2s" }}>
      {/* Top color accent bar by status */}
      <div style={{ height: 3, background: c.status === "active" ? "#10b981" : c.status === "scheduled" ? "#3b82f6" : c.status === "paused" ? "#f59e0b" : c.status === "completed" ? "#8b5cf6" : "#e2e8f0" }} />
      <div style={{ padding: "18px 20px" }}>
        {/* Header */}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 12 }}>
          <div style={{ flex: 1, minWidth: 0, paddingRight: 10 }}>
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: "#0f172a", fontFamily: "'DM Sans', sans-serif", lineHeight: 1.3, marginBottom: 3 }}>{c.name}</h3>
            <div style={{ fontSize: 12, color: "#94a3b8", fontFamily: "'DM Sans', sans-serif", display: "flex", alignItems: "center", gap: 4 }}>
              <Ico name="agent" size={11} />
              {agent?.agent_name || "Sin agente asignado"}
            </div>
          </div>
          <Badge status={c.status} />
        </div>

        {/* Progress */}
        <div style={{ marginBottom: 14 }}>
          <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 5 }}>
            <span style={{ fontSize: 11, color: "#94a3b8", fontFamily: "'DM Sans', sans-serif" }}>Progreso de llamadas</span>
            <span style={{ fontSize: 11, fontWeight: 700, color: "#374151", fontFamily: "'DM Sans', sans-serif" }}>{pct}%</span>
          </div>
          <div style={{ height: 6, background: "#f1f5f9", borderRadius: 99, overflow: "hidden" }}>
            <div style={{
              height: "100%", width: `${pct}%`, borderRadius: 99, transition: "width 0.5s ease",
              background: c.status === "active" ? "linear-gradient(90deg,#1e40af,#3b82f6)" : "#cbd5e1",
            }} />
          </div>
        </div>

        {/* Stats grid */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 8, marginBottom: 14 }}>
          {[
            { label: "Contactos", value: c.contacts.length.toLocaleString() },
            { label: "Realizadas", value: c.called.toLocaleString() },
            { label: "Pendientes", value: (c.contacts.length - c.called).toLocaleString() },
          ].map((s) => (
            <div key={s.label} style={{ background: "#f8fafc", borderRadius: 7, padding: "9px 10px", border: "1px solid #f1f5f9" }}>
              <div style={{ fontSize: 10, color: "#94a3b8", fontFamily: "'DM Sans', sans-serif", fontWeight: 600, marginBottom: 2, textTransform: "uppercase", letterSpacing: "0.04em" }}>{s.label}</div>
              <div style={{ fontSize: 17, fontWeight: 700, color: "#0f172a", fontFamily: "'DM Sans', sans-serif" }}>{s.value}</div>
            </div>
          ))}
        </div>

        {/* Schedule info */}
        <div style={{ padding: "9px 12px", background: "#f8fafc", borderRadius: 7, marginBottom: 14, display: "flex", alignItems: "center", gap: 8 }}>
          <Ico name="clock" size={13} />
          <span style={{ fontSize: 12, color: "#64748b", fontFamily: "'DM Sans', sans-serif" }}>
            {days} · {c.schedule?.startTime}–{c.schedule?.endTime} · {c.schedule?.callsPerMinute} llamadas/min
          </span>
        </div>

        {/* Actions */}
        <div style={{ display: "flex", gap: 7, flexWrap: "wrap" }}>
          {c.status === "draft" && (
            <Btn variant="primary" size="sm" icon={<Ico name="play" size={12} />} onClick={() => onAction("start", c.id)}>Iniciar campaña</Btn>
          )}
          {c.status === "active" && (
            <Btn variant="warning" size="sm" icon={<Ico name="pause" size={12} />} onClick={() => onAction("pause", c.id)}>Pausar</Btn>
          )}
          {c.status === "paused" && (
            <Btn variant="success" size="sm" icon={<Ico name="play" size={12} />} onClick={() => onAction("resume", c.id)}>Reanudar</Btn>
          )}
          {c.status === "scheduled" && (
            <Btn variant="ghost" size="sm" icon={<Ico name="clock" size={12} />} disabled>Esperando horario</Btn>
          )}
          <Btn variant="danger" size="sm" icon={<Ico name="trash" size={12} />} onClick={() => onAction("delete", c.id)}>Eliminar</Btn>
        </div>
      </div>
    </Card>
  );
}

// ─── CREATE CAMPAIGN WIZARD ───────────────────────────────────────────────────
function CreateWizard({ open, onClose, agents, onSave }) {
  const [step, setStep] = useState(0);
  const [form, setForm] = useState({
    name: "", agentId: "", startMode: "manual",
    schedule: { days: [0,1,2,3,4], startTime: "09:00", endTime: "18:00", callsPerMinute: 3 },
  });
  const [csvRows, setCsvRows] = useState([]);
  const [phoneCol, setPhoneCol] = useState("");
  const [nameCol, setNameCol] = useState("");
  const fileRef = useRef();

  const STEPS = ["Información", "Contactos", "Horario", "Resumen"];

  const handleFile = (file) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
      const rows = parseCSV(e.target.result);
      setCsvRows(rows);
      if (rows.length) {
        const cols = Object.keys(rows[0]);
        setPhoneCol(cols.find((c) => /phone|tel|cel|mobile|numero/i.test(c)) || cols[0]);
        setNameCol(cols.find((c) => /name|nombre|cliente/i.test(c)) || cols[1] || cols[0]);
      }
    };
    reader.readAsText(file);
  };

  const contacts = csvRows.map((r) => ({ phone: r[phoneCol] || "", name: r[nameCol] || "Sin nombre", ...r })).filter((c) => c.phone);
  const colOpts = csvRows.length ? Object.keys(csvRows[0]).map((k) => ({ value: k, label: k.replace(/_/g, " ") })) : [];

  const canNext = [
    form.name.trim() && form.agentId,
    csvRows.length > 0 && phoneCol,
    form.schedule.days.length > 0,
    true,
  ][step];

  const handleSave = () => {
    onSave({ ...form, contacts });
    setStep(0); setCsvRows([]); setPhoneCol(""); setNameCol("");
    setForm({ name: "", agentId: "", startMode: "manual", schedule: { days: [0,1,2,3,4], startTime: "09:00", endTime: "18:00", callsPerMinute: 3 } });
    onClose();
  };

  const summary = [
    ["Nombre", form.name],
    ["Agente", agents.find((a) => a.agent_id === form.agentId)?.agent_name || "—"],
    ["Contactos válidos", `${contacts.length} de ${csvRows.length} filas`],
    ["Días", form.schedule.days.map((d) => DAYS_FULL[d]).join(", ") || "—"],
    ["Horario", `${form.schedule.startTime} — ${form.schedule.endTime}`],
    ["Velocidad", `${form.schedule.callsPerMinute} llamadas / minuto`],
    ["Modo de inicio", form.startMode === "manual" ? "Manual" : "Automático (por horario)"],
  ];

  return (
    <Modal open={open} onClose={onClose} title="Nueva Campaña" subtitle="Complete los pasos para configurar su campaña de llamadas" width={580}>
      <StepBar steps={STEPS} current={step} />

      {/* Step 0 */}
      {step === 0 && (
        <>
          <Input label="Nombre de la campaña *" placeholder="Ej: Campaña Ventas Q1 2025" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <Select label="Agente Retell *"
            options={[{ value: "", label: "Seleccionar agente..." }, ...agents.map((a) => ({ value: a.agent_id, label: a.agent_name }))]}
            value={form.agentId} onChange={(e) => setForm({ ...form, agentId: e.target.value })}
          />
          <div style={{ marginBottom: 4 }}>
            <Label>Modo de activación</Label>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              {[["manual", "Manual", "Iniciás la campaña cuando vos quieras"], ["scheduled", "Automático", "Se activa según el horario configurado"]].map(([v, t, d]) => (
                <button key={v} onClick={() => setForm({ ...form, startMode: v })}
                  style={{
                    padding: "12px 14px", borderRadius: 8, cursor: "pointer", textAlign: "left",
                    border: `1.5px solid ${form.startMode === v ? "#1e40af" : "#e2e8f0"}`,
                    background: form.startMode === v ? "#eff6ff" : "#fff",
                    transition: "all 0.15s",
                  }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: form.startMode === v ? "#1e40af" : "#374151", fontFamily: "'DM Sans', sans-serif", marginBottom: 2 }}>{t}</div>
                  <div style={{ fontSize: 11, color: "#94a3b8", fontFamily: "'DM Sans', sans-serif" }}>{d}</div>
                </button>
              ))}
            </div>
          </div>
        </>
      )}

      {/* Step 1 */}
      {step === 1 && (
        <>
          <div
            onClick={() => fileRef.current.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); handleFile(e.dataTransfer.files[0]); }}
            style={{
              border: `2px dashed ${csvRows.length ? "#93c5fd" : "#cbd5e1"}`,
              borderRadius: 9, padding: "28px 20px", textAlign: "center", cursor: "pointer",
              background: csvRows.length ? "#eff6ff" : "#fafafa", transition: "all 0.2s",
              marginBottom: 14,
            }}
          >
            <div style={{ color: csvRows.length ? "#3b82f6" : "#94a3b8", marginBottom: 8, display: "flex", justifyContent: "center" }}>
              <Ico name={csvRows.length ? "check" : "upload"} size={26} />
            </div>
            <p style={{ margin: "0 0 4px", fontSize: 14, fontWeight: 600, color: csvRows.length ? "#1e40af" : "#374151", fontFamily: "'DM Sans', sans-serif" }}>
              {csvRows.length ? `${csvRows.length} filas cargadas correctamente` : "Arrastrá o hacé click para subir un CSV"}
            </p>
            <p style={{ margin: 0, fontSize: 11, color: "#94a3b8", fontFamily: "'DM Sans', sans-serif" }}>Archivos .csv o .txt con encabezados en la primera fila</p>
          </div>
          <input ref={fileRef} type="file" accept=".csv,.txt" style={{ display: "none" }} onChange={(e) => handleFile(e.target.files[0])} />
          {csvRows.length > 0 && (
            <>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <Select label="Columna de teléfono *" options={colOpts} value={phoneCol} onChange={(e) => setPhoneCol(e.target.value)} />
                <Select label="Columna de nombre" options={colOpts} value={nameCol} onChange={(e) => setNameCol(e.target.value)} />
              </div>
              <div style={{ padding: "10px 12px", background: "#eff6ff", borderRadius: 7, border: "1px solid #bfdbfe", marginBottom: 4 }}>
                <span style={{ fontSize: 12, color: "#1e40af", fontFamily: "'DM Sans', sans-serif", fontWeight: 600 }}>
                  {contacts.length} contactos válidos con número de teléfono
                </span>
              </div>
              <CSVTable rows={csvRows} />
            </>
          )}
        </>
      )}

      {/* Step 2 */}
      {step === 2 && <SchedulePicker value={form.schedule} onChange={(s) => setForm({ ...form, schedule: s })} />}

      {/* Step 3 */}
      {step === 3 && (
        <>
          <div style={{ background: "#f8fafc", borderRadius: 9, border: "1px solid #e2e8f0", overflow: "hidden", marginBottom: 16 }}>
            {summary.map(([k, v], i) => (
              <div key={k} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "11px 16px", borderBottom: i < summary.length - 1 ? "1px solid #f1f5f9" : "none" }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: "#64748b", fontFamily: "'DM Sans', sans-serif" }}>{k}</span>
                <span style={{ fontSize: 13, color: "#0f172a", fontFamily: "'DM Sans', sans-serif", fontWeight: 500, textAlign: "right", maxWidth: "60%" }}>{v}</span>
              </div>
            ))}
          </div>
          <div style={{ padding: "12px 14px", background: "#eff6ff", borderRadius: 8, border: "1px solid #bfdbfe" }}>
            <p style={{ margin: 0, fontSize: 12, color: "#1e40af", fontFamily: "'DM Sans', sans-serif", lineHeight: 1.5 }}>
              <strong>Todo listo.</strong> La campaña se creará en estado <em>{form.startMode === "manual" ? "Borrador" : "Programada"}</em> y podrá {form.startMode === "manual" ? "iniciarla manualmente desde el panel" : "activarse automáticamente según el horario configurado"}.
            </p>
          </div>
        </>
      )}

      {/* Footer nav */}
      <div style={{ display: "flex", justifyContent: "space-between", marginTop: 24, paddingTop: 18, borderTop: "1px solid #f1f5f9" }}>
        <Btn variant="ghost" onClick={step === 0 ? onClose : () => setStep(step - 1)}>
          {step === 0 ? "Cancelar" : "Anterior"}
        </Btn>
        {step < 3
          ? <Btn variant="primary" disabled={!canNext} onClick={() => setStep(step + 1)}>Continuar</Btn>
          : <Btn variant="primary" onClick={handleSave} icon={<Ico name="check" size={13} />}>Crear campaña</Btn>
        }
      </div>
    </Modal>
  );
}

// ─── SETTINGS MODAL ───────────────────────────────────────────────────────────
function SettingsModal({ open, onClose, config, onSave }) {
  const [local, setLocal] = useState(config);
  return (
    <Modal open={open} onClose={onClose} title="Configuración" subtitle="Credenciales de Supabase para conectar con Retell AI">
      <Input label="Supabase URL" placeholder="https://xxxx.supabase.co" value={local.url} onChange={(e) => setLocal({ ...local, url: e.target.value })} />
      <Input label="Supabase Anon Key" placeholder="eyJhbGciOiJIUzI1NiIs..." type="password" value={local.key} onChange={(e) => setLocal({ ...local, key: e.target.value })} />
      <div style={{ padding: "12px 14px", background: "#f8fafc", borderRadius: 8, border: "1px solid #e2e8f0", marginBottom: 20 }}>
        <p style={{ margin: 0, fontSize: 12, color: "#64748b", fontFamily: "'DM Sans', sans-serif", lineHeight: 1.6 }}>
          Configurá las Edge Functions en tu proyecto Supabase:<br />
          <code style={{ color: "#1e40af", fontSize: 11 }}>POST /functions/v1/retell-agents</code> — Lista agentes<br />
          <code style={{ color: "#1e40af", fontSize: 11 }}>POST /functions/v1/retell-call</code> — Inicia llamada
        </p>
      </div>
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
        <Btn variant="ghost" onClick={onClose}>Cancelar</Btn>
        <Btn variant="primary" onClick={() => { onSave(local); onClose(); }}>Guardar cambios</Btn>
      </div>
    </Modal>
  );
}

// ─── MAIN APP ─────────────────────────────────────────────────────────────────
export default function App() {
  const [agents, setAgents] = useState(MOCK_AGENTS);
  const [campaigns, setCampaigns] = useState([
    { id: "c1", name: "Bienvenida Nuevos Clientes", agentId: "agent_01", status: "paused",     contacts: Array(84).fill({}), called: 51, schedule: { days:[0,1,2,3,4], startTime:"09:00", endTime:"17:00", callsPerMinute:5 } },
    { id: "c2", name: "Encuesta de Satisfacción Q1", agentId: "agent_03", status: "scheduled", contacts: Array(220).fill({}), called: 0,  schedule: { days:[1,3], startTime:"10:00", endTime:"13:00", callsPerMinute:2 } },
    { id: "c3", name: "Recuperación de Cartera", agentId: "agent_02", status: "active",     contacts: Array(135).fill({}), called: 28, schedule: { days:[0,1,2,3,4,5], startTime:"08:00", endTime:"20:00", callsPerMinute:8 } },
  ]);
  const [createOpen, setCreateOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [loadingAgents, setLoadingAgents] = useState(false);
  const [toast, setToast] = useState({ msg: "", type: "info" });
  const [config, setConfig] = useState({ url: SUPABASE_URL, key: SUPABASE_ANON_KEY });
  const [tab, setTab] = useState("all");

  const showToast = (msg, type = "success") => {
    setToast({ msg, type });
    setTimeout(() => setToast({ msg: "", type: "info" }), 3500);
  };

  const loadAgents = async () => {
    setLoadingAgents(true);
    try {
      const data = await callEdge("retell-agents", {});
      setAgents(data.agents || data);
      showToast(`${(data.agents || data).length} agentes cargados desde Retell`, "success");
    } catch {
      setAgents(MOCK_AGENTS);
      showToast("Usando datos de demostración. Configure Supabase para datos reales.", "info");
    }
    setLoadingAgents(false);
  };

  const handleAction = (action, id) => {
    const map = { start: "active", pause: "paused", resume: "active" };
    setCampaigns((prev) => prev.map((c) => c.id !== id ? c : action === "delete" ? null : { ...c, status: map[action] }).filter(Boolean));
    const msgs = { start: "Campaña iniciada correctamente", pause: "Campaña pausada", resume: "Campaña reanudada", delete: "Campaña eliminada" };
    showToast(msgs[action], action === "delete" ? "error" : "success");
  };

  const handleSave = (form) => {
    setCampaigns((prev) => [{
      id: `c${Date.now()}`, name: form.name, agentId: form.agentId,
      status: form.startMode === "manual" ? "draft" : "scheduled",
      contacts: form.contacts, called: 0, schedule: form.schedule,
    }, ...prev]);
    showToast(`Campaña "${form.name}" creada exitosamente`, "success");
  };

  const tabs = [
    { key: "all", label: "Todas" },
    { key: "active", label: "Activas" },
    { key: "scheduled", label: "Programadas" },
    { key: "paused", label: "Pausadas" },
    { key: "draft", label: "Borradores" },
  ];
  const filtered = tab === "all" ? campaigns : campaigns.filter((c) => c.status === tab);

  const totalCalls = campaigns.reduce((s, c) => s + c.called, 0);
  const totalContacts = campaigns.reduce((s, c) => s + c.contacts.length, 0);
  const activeCount = campaigns.filter((c) => c.status === "active").length;

  return (
    <>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=DM+Sans:ital,opsz,wght@0,9..40,400;0,9..40,500;0,9..40,600;0,9..40,700;1,9..40,400&family=DM+Mono:wght@400;500&display=swap');
        *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
        body { background: #f1f5f9; font-family: 'DM Sans', sans-serif; -webkit-font-smoothing: antialiased; }
        button:focus-visible { outline: 2px solid #3b82f6; outline-offset: 2px; }
        ::-webkit-scrollbar { width: 6px; height: 6px; }
        ::-webkit-scrollbar-track { background: #f8fafc; }
        ::-webkit-scrollbar-thumb { background: #cbd5e1; border-radius: 99px; }
        @keyframes spin { to { transform: rotate(360deg); } }
        input[type="range"] { height: 4px; cursor: pointer; }
      `}</style>

      <div style={{ minHeight: "100vh", background: "#f1f5f9" }}>

        {/* SIDEBAR */}
        <div style={{
          position: "fixed", left: 0, top: 0, bottom: 0, width: 220,
          background: "#0f172a", display: "flex", flexDirection: "column",
          borderRight: "1px solid #1e293b", zIndex: 50,
        }}>
          {/* Logo */}
          <div style={{ padding: "20px 20px 18px", borderBottom: "1px solid #1e293b" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <div style={{ width: 34, height: 34, background: "#1e40af", borderRadius: 8, display: "flex", alignItems: "center", justifyContent: "center" }}>
                <Ico name="phone" size={16} />
              </div>
              <div>
                <div style={{ fontSize: 15, fontWeight: 700, color: "#f8fafc", letterSpacing: "-0.02em" }}>RetellOps</div>
                <div style={{ fontSize: 10, color: "#475569", letterSpacing: "0.06em", textTransform: "uppercase" }}>Campaign Manager</div>
              </div>
            </div>
          </div>

          {/* Nav */}
          <nav style={{ flex: 1, padding: "14px 10px" }}>
            {[
              { icon: "grid", label: "Dashboard", active: true },
              { icon: "flag", label: "Campañas", active: false },
              { icon: "users", label: "Contactos", active: false },
              { icon: "agent", label: "Agentes", active: false },
              { icon: "clock", label: "Horarios", active: false },
            ].map((item) => (
              <div key={item.label} style={{
                display: "flex", alignItems: "center", gap: 10,
                padding: "9px 12px", borderRadius: 7, marginBottom: 2, cursor: "pointer",
                background: item.active ? "#1e293b" : "transparent",
                color: item.active ? "#f8fafc" : "#64748b",
                fontSize: 13, fontWeight: item.active ? 600 : 500,
                transition: "all 0.15s",
              }}>
                <Ico name={item.icon} size={15} />
                {item.label}
              </div>
            ))}
          </nav>

          {/* Bottom */}
          <div style={{ padding: "14px 10px", borderTop: "1px solid #1e293b" }}>
            <div
              onClick={() => setSettingsOpen(true)}
              style={{
                display: "flex", alignItems: "center", gap: 10,
                padding: "9px 12px", borderRadius: 7, cursor: "pointer",
                color: "#64748b", fontSize: 13, fontWeight: 500,
                transition: "all 0.15s",
              }}
            >
              <Ico name="settings" size={15} />
              Configuración
            </div>
          </div>
        </div>

        {/* MAIN */}
        <div style={{ marginLeft: 220 }}>

          {/* TOPBAR */}
          <header style={{
            background: "#fff", borderBottom: "1px solid #e2e8f0",
            padding: "0 28px", height: 60,
            display: "flex", alignItems: "center", justifyContent: "space-between",
            position: "sticky", top: 0, zIndex: 40,
          }}>
            <div>
              <h1 style={{ fontSize: 17, fontWeight: 700, color: "#0f172a", margin: 0 }}>Panel de Campañas</h1>
              <p style={{ fontSize: 11, color: "#94a3b8", margin: 0, marginTop: 1 }}>
                {new Date().toLocaleDateString("es-AR", { weekday: "long", year: "numeric", month: "long", day: "numeric" })}
              </p>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <Btn variant="ghost" size="sm" icon={<Ico name="refresh" size={13} />} loading={loadingAgents} onClick={loadAgents}>
                Sincronizar Agentes
              </Btn>
              <Btn variant="primary" size="sm" icon={<Ico name="plus" size={13} />} onClick={() => setCreateOpen(true)}>
                Nueva Campaña
              </Btn>
            </div>
          </header>

          <div style={{ padding: "26px 28px" }}>

            {/* KPI CARDS */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 14, marginBottom: 26 }}>
              {[
                { label: "Total campañas", value: campaigns.length, icon: "flag", color: "#1e40af", light: "#eff6ff" },
                { label: "Campañas activas", value: activeCount, icon: "play", color: "#059669", light: "#ecfdf5" },
                { label: "Total contactos", value: totalContacts.toLocaleString(), icon: "users", color: "#7c3aed", light: "#f5f3ff" },
                { label: "Llamadas realizadas", value: totalCalls.toLocaleString(), icon: "phone", color: "#d97706", light: "#fffbeb" },
              ].map((k) => (
                <Card key={k.label} style={{ padding: "18px 20px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                    <div>
                      <p style={{ margin: "0 0 6px", fontSize: 11, fontWeight: 600, color: "#94a3b8", textTransform: "uppercase", letterSpacing: "0.06em" }}>{k.label}</p>
                      <p style={{ margin: 0, fontSize: 26, fontWeight: 800, color: "#0f172a", letterSpacing: "-0.03em" }}>{k.value}</p>
                    </div>
                    <div style={{ width: 38, height: 38, borderRadius: 9, background: k.light, display: "flex", alignItems: "center", justifyContent: "center", color: k.color, flexShrink: 0 }}>
                      <Ico name={k.icon} size={17} />
                    </div>
                  </div>
                </Card>
              ))}
            </div>

            {/* AGENT STRIP */}
            <Card style={{ padding: "14px 18px", marginBottom: 22 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                  <Ico name="agent" size={14} />
                  <span style={{ fontSize: 13, fontWeight: 700, color: "#0f172a" }}>Agentes disponibles</span>
                  <span style={{ fontSize: 11, color: "#94a3b8", background: "#f1f5f9", padding: "2px 7px", borderRadius: 99 }}>{agents.length}</span>
                </div>
                <div style={{ width: 8, height: 8, borderRadius: "50%", background: "#10b981", boxShadow: "0 0 0 2px #ecfdf5" }} />
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {agents.map((a) => (
                  <div key={a.agent_id} style={{
                    display: "flex", alignItems: "center", gap: 8,
                    padding: "7px 12px", background: "#f8fafc", borderRadius: 7,
                    border: "1px solid #e2e8f0",
                  }}>
                    <div style={{ width: 26, height: 26, borderRadius: "50%", background: "#dbeafe", display: "flex", alignItems: "center", justifyContent: "center", color: "#1e40af", flexShrink: 0 }}>
                      <Ico name="agent" size={12} />
                    </div>
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 600, color: "#0f172a" }}>{a.agent_name}</div>
                      <div style={{ fontSize: 10, color: "#94a3b8", fontFamily: "'DM Mono', monospace" }}>{a.agent_id}</div>
                    </div>
                  </div>
                ))}
              </div>
            </Card>

            {/* CAMPAIGNS SECTION */}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
              {/* Tabs */}
              <div style={{ display: "flex", gap: 2, background: "#fff", padding: "3px", borderRadius: 9, border: "1px solid #e2e8f0" }}>
                {tabs.map((t) => {
                  const count = t.key === "all" ? campaigns.length : campaigns.filter((c) => c.status === t.key).length;
                  return (
                    <button key={t.key} onClick={() => setTab(t.key)}
                      style={{
                        padding: "6px 14px", borderRadius: 7, border: "none", cursor: "pointer",
                        background: tab === t.key ? "#0f172a" : "transparent",
                        color: tab === t.key ? "#f8fafc" : "#64748b",
                        fontSize: 12, fontWeight: 600, fontFamily: "'DM Sans', sans-serif",
                        transition: "all 0.15s", display: "flex", alignItems: "center", gap: 6,
                      }}>
                      {t.label}
                      {count > 0 && (
                        <span style={{
                          fontSize: 10, fontWeight: 700,
                          background: tab === t.key ? "#1e293b" : "#f1f5f9",
                          color: tab === t.key ? "#94a3b8" : "#64748b",
                          padding: "1px 6px", borderRadius: 99,
                        }}>{count}</span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* GRID */}
            {filtered.length === 0 ? (
              <Card style={{ padding: "48px 20px", textAlign: "center" }}>
                <div style={{ color: "#cbd5e1", display: "flex", justifyContent: "center", marginBottom: 14 }}>
                  <Ico name="flag" size={40} />
                </div>
                <p style={{ fontSize: 15, fontWeight: 600, color: "#94a3b8", marginBottom: 6 }}>No hay campañas</p>
                <p style={{ fontSize: 13, color: "#cbd5e1", marginBottom: 20 }}>Creá tu primera campaña para comenzar a gestionar llamadas</p>
                <div style={{ display: "flex", justifyContent: "center" }}>
                  <Btn variant="primary" icon={<Ico name="plus" size={14} />} onClick={() => setCreateOpen(true)}>Nueva Campaña</Btn>
                </div>
              </Card>
            ) : (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(360px, 1fr))", gap: 14 }}>
                {filtered.map((c) => <CampaignCard key={c.id} c={c} agents={agents} onAction={handleAction} />)}
              </div>
            )}
          </div>
        </div>
      </div>

      <CreateWizard open={createOpen} onClose={() => setCreateOpen(false)} agents={agents} onSave={handleSave} />
      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} config={config} onSave={setConfig} />
      <Toast msg={toast.msg} type={toast.type} onClose={() => setToast({ msg: "", type: "info" })} />
    </>
  );
}
