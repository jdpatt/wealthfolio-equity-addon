/** Tiny style object and primitives. Plain inline styles only (no Tailwind, no host UI library). */
import { useId, type CSSProperties, type ReactNode } from "react";

export const S = {
  page: { padding: 20, fontFamily: "system-ui, sans-serif", fontSize: 14, lineHeight: 1.45, color: "inherit", maxWidth: 1100 } as CSSProperties,
  h1: { margin: "0 0 12px", fontSize: 22 } as CSSProperties,
  h2: { margin: "18px 0 8px", fontSize: 17 } as CSSProperties,
  h3: { margin: "12px 0 6px", fontSize: 15 } as CSSProperties,
  row: { display: "flex", flexWrap: "wrap", gap: 8, alignItems: "flex-end", margin: "6px 0" } as CSSProperties,
  card: { border: "1px solid #8886", borderRadius: 8, padding: 12, margin: "8px 0" } as CSSProperties,
  cardWarn: { border: "2px solid #d97706", borderRadius: 8, padding: 12, margin: "8px 0", background: "rgba(217,119,6,0.10)" } as CSSProperties,
  note: { border: "1px solid #8886", borderRadius: 6, padding: "6px 10px", margin: "6px 0", background: "rgba(128,128,128,0.10)" } as CSSProperties,
  notice: { border: "1px solid #d97706", borderRadius: 6, padding: "6px 10px", margin: "6px 0", background: "rgba(217,119,6,0.12)" } as CSSProperties,
  error: { border: "1px solid #c44", borderRadius: 6, padding: "6px 10px", margin: "6px 0", background: "rgba(204,68,68,0.12)" } as CSSProperties,
  ok: { border: "1px solid #4a8", borderRadius: 6, padding: "6px 10px", margin: "6px 0", background: "rgba(68,170,136,0.12)" } as CSSProperties,
  btn: { padding: "5px 12px", border: "1px solid #888", borderRadius: 6, background: "transparent", color: "inherit", cursor: "pointer", font: "inherit" } as CSSProperties,
  btnPrimary: { padding: "5px 12px", border: "1px solid #2563eb", borderRadius: 6, background: "#2563eb", color: "#fff", cursor: "pointer", font: "inherit" } as CSSProperties,
  btnOff: { opacity: 0.45, cursor: "not-allowed" } as CSSProperties,
  input: { padding: "4px 6px", border: "1px solid #888", borderRadius: 6, background: "transparent", color: "inherit", font: "inherit", minWidth: 0 } as CSSProperties,
  label: { display: "flex", flexDirection: "column", gap: 2, fontSize: 12 } as CSSProperties,
  table: { borderCollapse: "collapse", width: "100%", fontSize: 13 } as CSSProperties,
  th: { textAlign: "left", padding: "4px 8px", borderBottom: "2px solid #8888", whiteSpace: "nowrap" } as CSSProperties,
  td: { padding: "4px 8px", borderBottom: "1px solid #8884", verticalAlign: "top" } as CSSProperties,
  num: { textAlign: "right", fontVariantNumeric: "tabular-nums" } as CSSProperties,
  muted: { opacity: 0.7 } as CSSProperties,
  tabs: { display: "flex", gap: 4, borderBottom: "1px solid #8886", margin: "0 0 12px", flexWrap: "wrap" } as CSSProperties,
  pre: { whiteSpace: "pre-wrap", wordBreak: "break-all", fontSize: 12, margin: 0 } as CSSProperties,
};

export function Btn(p: {
  onClick: () => void;
  children: ReactNode;
  disabled?: boolean;
  primary?: boolean;
  title?: string;
  type?: "button" | "submit";
}) {
  return (
    <button
      type={p.type ?? "button"}
      title={p.title}
      disabled={p.disabled}
      onClick={p.onClick}
      style={{ ...(p.primary ? S.btnPrimary : S.btn), ...(p.disabled ? S.btnOff : {}) }}
    >
      {p.children}
    </button>
  );
}

/** Label wrapping a control so every input has an accessible name. */
export function Field(p: { label: string; children: ReactNode; hint?: string; width?: number | string }) {
  return (
    <label style={{ ...S.label, width: p.width }}>
      <span>{p.label}</span>
      {p.children}
      {p.hint ? <span style={S.muted}>{p.hint}</span> : null}
    </label>
  );
}

export function TextInput(p: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: "text" | "date" | "number";
  width?: number | string;
  hint?: string;
  step?: string;
  placeholder?: string;
  disabled?: boolean;
}) {
  return (
    <Field label={p.label} hint={p.hint} width={p.width}>
      <input
        style={S.input}
        type={p.type ?? "text"}
        step={p.step}
        value={p.value}
        placeholder={p.placeholder}
        disabled={p.disabled}
        onChange={(e) => p.onChange(e.target.value)}
      />
    </Field>
  );
}

export function SelectInput<T extends string>(p: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (v: T) => void;
  width?: number | string;
}) {
  return (
    <Field label={p.label} width={p.width}>
      <select style={S.input} value={p.value} onChange={(e) => p.onChange(e.target.value as T)}>
        {p.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

export function Check(p: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
      <input type="checkbox" checked={p.checked} onChange={(e) => p.onChange(e.target.checked)} />
      <span>{p.label}</span>
    </label>
  );
}

export function Message(p: { kind: "error" | "notice" | "note" | "ok"; children: ReactNode }) {
  const style = p.kind === "error" ? S.error : p.kind === "notice" ? S.notice : p.kind === "ok" ? S.ok : S.note;
  return (
    <div role={p.kind === "error" ? "alert" : "status"} style={style}>
      {p.children}
    </div>
  );
}

export function Errors({ errors }: { errors: readonly string[] }) {
  if (!errors.length) return null;
  return (
    <Message kind="error">
      <ul style={{ margin: 0, paddingLeft: 18 }}>
        {errors.map((e, i) => (
          <li key={i}>{e}</li>
        ))}
      </ul>
    </Message>
  );
}

export interface TabDef<T extends string> {
  id: T;
  label: string;
}

export function Tabs<T extends string>(p: { tabs: readonly TabDef<T>[]; active: T; onChange: (t: T) => void }) {
  const base = useId();
  return (
    <div role="tablist" aria-label="Equity sections" style={S.tabs}>
      {p.tabs.map((t) => {
        const on = t.id === p.active;
        return (
          <button
            key={t.id}
            role="tab"
            id={`${base}-${t.id}`}
            aria-selected={on}
            aria-controls={`${base}-panel`}
            type="button"
            onClick={() => p.onChange(t.id)}
            style={{
              ...S.btn,
              border: "none",
              borderBottom: on ? "3px solid #2563eb" : "3px solid transparent",
              borderRadius: 0,
              fontWeight: on ? 700 : 400,
            }}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}

export const TabPanel = (p: { children: ReactNode; label: string }) => (
  <div role="tabpanel" aria-label={p.label}>
    {p.children}
  </div>
);

/** Clipboard copy with execCommand fallback. Returns a status line. */
export async function copyText(text: string): Promise<string> {
  try {
    await navigator.clipboard.writeText(text);
    return "Copied to the clipboard.";
  } catch (e1) {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      if (ok) return "Copied to the clipboard.";
    } catch {
      /* fall through */
    }
    return `Clipboard is blocked (${e1 instanceof Error ? e1.message : String(e1)}). Select the text in the box and copy it manually.`;
  }
}
