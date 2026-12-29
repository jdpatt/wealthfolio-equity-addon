import type { ReactNode } from "react";
import { fmtCurrency, fmtDate, fmtShares } from "../format";
import type { ValueEvent, ValueEventKind, ValueHolding } from "../viewModel";
import { TOOLTIP_BOX } from "./parts";

/** Letters and colours like Wealthfolio's activity markers (B buy, S sell, T transfer). */
export const EVENT: Record<ValueEventKind, { label: string; letter: string; fill: string; text: string }> = {
  vest: { label: "RSU vest", letter: "V", fill: "var(--success)", text: "var(--success-foreground)" },
  purchase: { label: "ESPP purchase", letter: "P", fill: "var(--info)", text: "var(--info-foreground)" },
  sale: { label: "Sale", letter: "S", fill: "var(--destructive)", text: "var(--destructive-foreground)" },
  moved: { label: "Moved out", letter: "T", fill: "var(--primary)", text: "var(--primary-foreground)" },
};

export function EventLetter({ kind, small }: { kind: ValueEventKind; small?: boolean }) {
  const e = EVENT[kind];
  return (
    <span className={`inline-flex shrink-0 items-center justify-center rounded-full font-bold ${small ? "size-3.5 text-[8px]" : "size-4 text-[10px]"}`} style={{ backgroundColor: e.fill, color: e.text }} aria-hidden="true">
      {e.letter}
    </span>
  );
}

/** Layout shared by the chart popovers: a muted title, the amount in bold, then the details. */
export function ChartPopover({ title, value, children }: { title: ReactNode; value: number | null; children?: ReactNode }) {
  return (
    <div className={`${TOOLTIP_BOX} grid gap-1`}>
      <div className="text-muted-foreground">{title}</div>
      <div className="text-base font-bold tabular-nums">{fmtCurrency(value)}</div>
      {children}
    </div>
  );
}

/** Popover of the value over time and future vesting charts: date, value and shares, then the price and events where given. */
export function ValuePopover({ date, value, shares, holdings = [], events = [] }: { date: string; value: number | null; shares: number; holdings?: readonly ValueHolding[]; events?: readonly ValueEvent[] }) {
  return (
    <ChartPopover title={fmtDate(date)} value={value}>
      <div className="tabular-nums">
        {fmtShares(shares)} shares
        {holdings.length === 1 ? ` @ ${fmtCurrency(holdings[0]!.close)}` : null}
      </div>
      {holdings.length > 1
        ? holdings.map((h) => (
            <div key={h.symbol} className="text-muted-foreground tabular-nums">
              {fmtShares(h.shares)} {h.symbol} @ {fmtCurrency(h.close)}
            </div>
          ))
        : null}
      {events.length ? (
        <ul className="grid gap-0.5 border-t pt-1">
          {events.map((e, i) => (
            <li key={i} className="flex items-center gap-1.5">
              <EventLetter kind={e.kind} small />
              <span>
                {EVENT[e.kind].label} {fmtDate(e.date)}
              </span>
              <span className="text-muted-foreground ms-auto ps-2 tabular-nums">
                {e.kind === "sale" || e.kind === "moved" ? "−" : "+"}
                {fmtShares(e.shares)} {e.symbol}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </ChartPopover>
  );
}
