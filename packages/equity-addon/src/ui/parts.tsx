/**
 * Small building blocks on top of `@wealthfolio/ui` (host-provided at runtime, styled by the host's Tailwind CSS).
 * Only utility classes that Wealthfolio's own screens use are used here, because the host stylesheet is
 * generated from the host's source and the addon ships no CSS of its own.
 */
import { useId, useState, type ReactNode } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogFooter,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
} from "@wealthfolio/ui";
import { planOf, type EquityPlan, type PlanRef, type Settings } from "equity-core";
import { normSymbol } from "../prices";
import { describeError } from "../viewModel";

/** Small uppercase label above a card title (as on the goal page). */
function Kicker({ children }: { children: ReactNode }) {
  return <div className="text-muted-foreground text-xs font-medium uppercase tracking-wider">{children}</div>;
}

export function CardHeading({ kicker, title, aside }: { kicker: string; title?: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0 space-y-0.5">
        <Kicker>{kicker}</Kicker>
        {title ? <h2 className="text-base font-semibold">{title}</h2> : null}
      </div>
      {aside}
    </div>
  );
}

export type NoticeKind = "info" | "warning" | "error" | "success";

export function Notice({ kind = "info", children }: { kind?: NoticeKind; children: ReactNode }) {
  const variant = kind === "error" ? "destructive" : kind === "warning" ? "warning" : kind === "success" ? "success" : "default";
  return (
    <Alert variant={variant} role={kind === "error" ? "alert" : "status"}>
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

export function ErrorList({ errors }: { errors: readonly string[] }) {
  if (errors.length === 0) return null;
  return (
    <Alert variant="destructive" role="alert">
      <AlertDescription>
        <ul className="list-disc space-y-0.5 ps-4">
          {errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

export function Field(p: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: "text" | "number" | "date";
  placeholder?: string;
  hint?: string;
  step?: string;
  className?: string;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className={`space-y-1.5 ${p.className ?? ""}`}>
      <Label htmlFor={id}>{p.label}</Label>
      <Input
        id={id}
        type={p.type ?? "text"}
        step={p.type === "number" ? (p.step ?? "any") : undefined}
        value={p.value}
        placeholder={p.placeholder}
        disabled={p.disabled}
        aria-describedby={p.hint ? `${id}-hint` : undefined}
        onChange={(e) => p.onChange(e.target.value)}
      />
      {p.hint ? (
        <p id={`${id}-hint`} className="text-muted-foreground text-xs">
          {p.hint}
        </p>
      ) : null}
    </div>
  );
}

interface Option<T extends string> {
  value: T;
  label: string;
}

/** Which plan an award or offering belongs to: the first unless chosen. Nothing while there is only one. */
export function PlanField({ plans, value, onChange }: { plans: readonly EquityPlan[]; value: string; onChange: (planId: string) => void }) {
  if (plans.length < 2) return null;
  return (
    <SelectField
      label="Plan"
      value={plans.some((p) => p.id === value) ? value : plans[0]!.id}
      options={plans.map((p) => ({ value: p.id, label: p.name }))}
      onChange={onChange}
      hint="Sets the account, symbol and defaults (Settings)"
    />
  );
}

/**
 * Shown when an existing record's symbol is edited: a new ticker for the same stock, or a correction of this record only?
 * Starts as a new ticker when the record is linked to Wealthfolio, since the link already says which stock it is.
 */
export function useTickerChange(was: string | undefined, now: string, linked: boolean): { tickerWas: string | undefined; field: ReactNode } {
  const [choice, setChoice] = useState(linked);
  const to = normSymbol(now);
  if (!was || !to || to === was) return { tickerWas: undefined, field: null };
  return {
    tickerWas: choice ? was : undefined,
    field: (
      <SwitchField
        label={`${was} changed its ticker to ${to}`}
        checked={choice}
        onChange={setChoice}
        hint={choice ? `Every ${was} award and offering becomes ${to}, with its splits and manual price. Links stay.` : `Only this one becomes ${to}, because ${was} was the wrong stock.`}
      />
    ),
  };
}

/** The name of a record's plan, under its title; nothing while there is only one. */
export function PlanNote({ rec, settings }: { rec: PlanRef; settings: Settings }) {
  return settings.plans.length > 1 ? <div className="text-muted-foreground text-xs">Plan: {planOf(rec, settings).name}</div> : null;
}

export function SelectField<T extends string>(p: {
  label: string;
  value: T;
  options: readonly Option<T>[];
  onChange: (v: T) => void;
  className?: string;
  hint?: string;
}) {
  const id = useId();
  // Not space-y: Base UI renders a hidden input after the trigger, so space-y would give the trigger a bottom
  // margin and lift it out of line with Inputs in an items-end row. Gap skips the out-of-flow input.
  return (
    <div className={`flex flex-col gap-1.5 ${p.className ?? ""}`}>
      <Label htmlFor={id}>{p.label}</Label>
      <Select value={p.value} items={[...p.options]} onValueChange={(v) => p.onChange(v as T)}>
        <SelectTrigger id={id} aria-label={p.label} aria-describedby={p.hint ? `${id}-hint` : undefined} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {p.options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {p.hint ? (
        <p id={`${id}-hint`} className="text-muted-foreground text-xs">
          {p.hint}
        </p>
      ) : null}
    </div>
  );
}

export function SwitchField(p: { label: string; checked: boolean; onChange: (v: boolean) => void; hint?: string }) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4 rounded-md border p-3">
      <div className="space-y-0.5">
        <Label htmlFor={id}>{p.label}</Label>
        {p.hint ? <p className="text-muted-foreground text-xs">{p.hint}</p> : null}
      </div>
      <Switch id={id} checked={p.checked} onCheckedChange={(v) => p.onChange(Boolean(v))} aria-label={p.label} />
    </div>
  );
}

/** "Hide sold" for the Vested and Purchases tables: leaves out lots with no shares held. */
/** "Hide sold", on by default: the rows to show, and the toggle (null while nothing is gone). */
export function useHideSold<T>(rows: readonly T[], gone: (r: T) => boolean): { shown: readonly T[]; toggle: ReactNode } {
  const [hide, setHide] = useState(true);
  const count = rows.filter(gone).length;
  return { shown: hide ? rows.filter((r) => !gone(r)) : rows, toggle: count > 0 ? <HideSoldToggle checked={hide} onChange={setHide} count={count} /> : null };
}

function HideSoldToggle({ checked, onChange, count }: { checked: boolean; onChange: (v: boolean) => void; count: number }) {
  const id = useId();
  return (
    <div className="flex items-center gap-2">
      <Checkbox id={id} checked={checked} onCheckedChange={(v) => onChange(v === true)} />
      <Label htmlFor={id} className="text-muted-foreground text-xs font-normal">
        Hide sold{count > 0 ? ` (${count})` : ""}
      </Label>
    </div>
  );
}

export const COPIED = "Copied to the clipboard.";

/** Copies `text`; returns `COPIED`, or what to do instead when the clipboard is blocked. */
export async function copyText(text: string): Promise<string> {
  try {
    await navigator.clipboard.writeText(text);
    return COPIED;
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
      if (ok) return COPIED;
    } catch {
      /* fall through */
    }
    return `Clipboard is blocked (${e1 instanceof Error ? e1.message : String(e1)}). Select the text in the box and copy it manually.`;
  }
}

/**
 * Wealthfolio sandboxes addons with `sandbox="allow-scripts"` only (no `allow-forms`), so the browser
 * aborts <form> submission before any submit event fires. Never use <form onSubmit> in this addon:
 * wrap fields in a div with this key handler and give the save button an onClick.
 */
export function submitOnEnter(action: () => void) {
  return (e: { key: string; shiftKey: boolean; target: EventTarget | null; preventDefault: () => void }) => {
    const el = e.target as HTMLElement | null;
    if (e.key !== "Enter" || e.shiftKey || !el || el.tagName === "TEXTAREA" || el.tagName === "BUTTON") return;
    e.preventDefault();
    action();
  };
}

/** Busy flag and errors of a dialog's save: `run` shows a thrown error in the dialog instead of closing it. */
export function useSave() {
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setErrors([describeError(e)]);
    } finally {
      setBusy(false);
    }
  };
  return { errors, setErrors, busy, run };
}

/** Cancel and save buttons of a dialog form; both are off while saving. */
export function FormFooter(p: { busy?: boolean; onCancel: () => void; onSave: () => void; saveLabel: ReactNode; cancelLabel?: string; saveDisabled?: boolean }) {
  return (
    <DialogFooter>
      <Button type="button" variant="outline" onClick={p.onCancel} disabled={p.busy}>
        {p.cancelLabel ?? "Cancel"}
      </Button>
      <Button type="button" onClick={p.onSave} disabled={p.busy || p.saveDisabled}>
        {p.saveLabel}
      </Button>
    </DialogFooter>
  );
}

/** A dialog open while `item` is set; its body renders only then. `wide`: a taller, wider form that scrolls. */
export function ItemDialog<T>(p: { item: T | null | undefined; onClose: () => void; wide?: boolean; children: (item: T) => ReactNode }) {
  return (
    <Dialog open={p.item != null} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className={p.wide ? "max-h-[90vh] overflow-y-auto sm:max-w-2xl" : "sm:max-w-xl"}>{p.item != null ? p.children(p.item) : null}</DialogContent>
    </Dialog>
  );
}

/** A colour dot (or a wider bar for a shaded range) for chart legends. */
export function Swatch({ color, wide = false }: { color: string; wide?: boolean }) {
  return <span className={wide ? "inline-block h-2.5 w-4 rounded-sm" : "inline-block size-2.5 rounded-full"} style={{ backgroundColor: color }} aria-hidden="true" />;
}

/** A small chart legend, laid out at the end of a card heading. */
export function Legend({ items }: { items: readonly { key: string; mark: ReactNode; label: ReactNode }[] }) {
  return (
    <ul className="text-muted-foreground flex flex-wrap justify-end gap-x-4 gap-y-1 text-xs">
      {items.map((i) => (
        <li key={i.key} className="flex items-center gap-1.5">
          {i.mark}
          {i.label}
        </li>
      ))}
    </ul>
  );
}

/** The box around a chart tooltip. */
export const TOOLTIP_BOX = "bg-popover text-popover-foreground rounded-md border p-2 text-xs shadow-md";
