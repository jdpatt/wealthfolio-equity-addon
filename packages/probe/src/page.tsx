import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Account, AddonContext, Goal, Holding } from "@wealthfolio/addon-sdk";
import { ADDON_ID, VARIANT } from "./variant";
import { loadResults, saveResults, errInfo, type ProbeResult } from "./store";
import * as P from "./probes";

const S = {
  page: { padding: 20, fontFamily: "system-ui, sans-serif", fontSize: 13, color: "inherit", maxWidth: 1100 } as const,
  h: { margin: "14px 0 6px", fontSize: 15 } as const,
  row: { display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", margin: "4px 0" } as const,
  btn: { padding: "4px 10px", border: "1px solid #888", borderRadius: 4, background: "transparent", color: "inherit", cursor: "pointer" } as const,
  btnOff: { opacity: 0.4, cursor: "not-allowed" } as const,
  warn: { border: "2px solid #d97706", padding: 10, borderRadius: 6, background: "rgba(217,119,6,0.12)" } as const,
  pre: { whiteSpace: "pre-wrap", wordBreak: "break-all", fontSize: 11, margin: 0, maxHeight: 220, overflow: "auto" } as const,
  box: { border: "1px solid #8886", borderRadius: 4, padding: 6, marginBottom: 6 } as const,
  input: { padding: "3px 6px", border: "1px solid #888", borderRadius: 4, background: "transparent", color: "inherit" } as const,
};

function Btn(p: { onClick: () => void; disabled?: boolean; children: React.ReactNode; title?: string }) {
  return (
    <button title={p.title} style={{ ...S.btn, ...(p.disabled ? S.btnOff : {}) }} disabled={p.disabled} onClick={p.onClick}>
      {p.children}
    </button>
  );
}

function toMarkdown(results: ProbeResult[]): string {
  const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  const lines = ["| time | variant | probe | label | ok | ms | summary |", "|---|---|---|---|---|---|---|"];
  for (const r of results) {
    const sum = r.ok ? JSON.stringify(r.data) : `${r.error?.name}: ${r.error?.message}`;
    lines.push(
      `| ${r.timestamp} | ${r.variant} | ${r.probe} | ${esc(r.label ?? "")} | ${r.ok ? "ok" : "FAIL"} | ${r.durationMs} | ${esc((sum ?? "").slice(0, 600))} |`,
    );
  }
  return lines.join("\n");
}

async function copyText(text: string): Promise<string> {
  try {
    await navigator.clipboard.writeText(text);
    return "copied via navigator.clipboard";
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
      if (ok) return "copied via execCommand";
    } catch {
      /* fall through */
    }
    return `clipboard blocked (${errInfo(e1).message}); select text in the box below and copy manually`;
  }
}

export function makePage(ctx: AddonContext, bootedAt: string) {
  return function ProbePage() {
    const [results, setResults] = useState<ProbeResult[]>([]);
    const resultsRef = useRef<ProbeResult[]>([]);
    const [accounts, setAccounts] = useState<Account[]>([]);
    const [holdings, setHoldings] = useState<Holding[]>([]);
    const [goals, setGoals] = useState<Goal[]>([]);
    const [accountId, setAccountId] = useState("");
    const [holdingKey, setHoldingKey] = useState("");
    const [goalId, setGoalId] = useState("");
    const [fundingAccountId, setFundingAccountId] = useState("");
    const [sharePct, setSharePct] = useState("10");
    const [price, setPrice] = useState("100");
    const [bogus, setBogus] = useState("NOT-A-REAL-ASSET-ID");
    const [snapLabel, setSnapLabel] = useState("snap1");
    const [busy, setBusy] = useState<string | null>(null);
    const [exportText, setExportText] = useState("");
    const [status, setStatus] = useState("");
    const snaps = useRef<P.Snapshot[]>([]);

    const account = accounts.find((a) => a.id === accountId);
    const goal = goals.find((g) => g.id === goalId);
    const holding = holdings.find((h) => `${h.accountId}:${h.instrument?.id}` === holdingKey);
    const scratchOk = P.isScratchName(account?.name);
    const goalScratchOk = P.isScratchName(goal?.title);

    const persist = useCallback(async (r: ProbeResult) => {
      const next = [...resultsRef.current, r];
      resultsRef.current = next;
      setResults(next);
      try {
        const kept = await saveResults(ctx, next);
        resultsRef.current = kept;
      } catch (e) {
        setStatus(`saving results failed: ${errInfo(e).message}`);
      }
    }, []);

    const run = useCallback(
      async (probe: string, label: string | undefined, fn: () => Promise<unknown>) => {
        setBusy(`${probe} ${label ?? ""}`);
        const r = await P.timed(probe, label, fn);
        await persist(r);
        setBusy(null);
        return r;
      },
      [persist],
    );

    useEffect(() => {
      void (async () => {
        const stored = await loadResults(ctx);
        resultsRef.current = stored;
        setResults(stored);
        try {
          const accs = await ctx.api.accounts.getAll();
          setAccounts(accs);
          const hs = await P.allHoldings(ctx, accs);
          setHoldings(hs.filter((h) => h.holdingType === "security" && h.instrument));
        } catch (e) {
          setStatus(`initial load failed: ${errInfo(e).name}: ${errInfo(e).message}`);
        }
        try {
          setGoals(await ctx.api.goals.getAll());
        } catch (e) {
          setStatus((s) => `${s} goals load failed: ${errInfo(e).message}`);
        }
      })();
    }, []);

    const guardedWrite = (what: string, ok: boolean, fn: () => Promise<unknown>, probe: string, label: string) => async () => {
      if (!ok) return;
      if (!window.confirm(`WRITE: ${what}\n\nProceed?`)) return;
      await run(probe, label, fn);
    };

    const accHoldings = useMemo(() => holdings, [holdings]);
    const lastSnaps = () => snaps.current.slice(-2);

    return (
      <div style={S.page}>
        <h2 style={{ margin: 0 }}>Equity probe {VARIANT.toUpperCase()} <small>({ADDON_ID})</small></h2>
        <div>Booted at {bootedAt}. Results are saved to storage key probe:results (last runs kept, under the 250 KB cap).</div>
        <div style={{ ...S.warn, margin: "8px 0" }}>
          <b>SAFETY:</b> every WRITE (activities.create, goals.saveFunding) is disabled unless the target account name starts with
          <code> SCRATCH-</code> (for goals: the goal title starts with <code>SCRATCH-</code>), and asks for confirmation. Writes never run at boot.
          Use only a scratch profile. {busy ? <b> Running: {busy}…</b> : null} {status}
        </div>

        <div style={S.row}>
          <label>Account:&nbsp;
            <select style={S.input} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              <option value="">(none)</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>{a.name} [{a.trackingMode}]{P.isScratchName(a.name) ? "" : " - writes locked"}</option>
              ))}
            </select>
          </label>
          <label>Held asset (for P8):&nbsp;
            <select style={S.input} value={holdingKey} onChange={(e) => setHoldingKey(e.target.value)}>
              <option value="">(none)</option>
              {accHoldings.map((h) => (
                <option key={`${h.accountId}:${h.instrument?.id}`} value={`${h.accountId}:${h.instrument?.id}`}>
                  {h.instrument?.symbol} (acct {accounts.find((a) => a.id === h.accountId)?.name ?? h.accountId.slice(0, 6)}, qty {h.quantity})
                </option>
              ))}
            </select>
          </label>
          <span>{account ? (scratchOk ? "write-enabled" : "WRITE LOCKED (not SCRATCH-)") : ""}</span>
        </div>

        <h3 style={S.h}>P1-P3 launch, route, badge</h3>
        <div style={S.row}>
          <Btn onClick={() => void run("P1", "boot status", () => P.p1(ctx, bootedAt))}>P1 boot status</Btn>
          <Btn onClick={() => void run("P2", "ctx shape + route errors", () => P.p2(ctx))}>P2 ctx shape / route errors</Btn>
          <Btn onClick={() => void run("P3", "sidebar relabel", () => P.p3Relabel(ctx))}>P3 relabel sidebar</Btn>
          <Btn onClick={() => void run("P3", "toast", () => P.p3Toast(ctx))}>P3 toast</Btn>
        </div>

        <h3 style={S.h}>P4 quotes</h3>
        <div style={S.row}>
          <input style={S.input} value={bogus} onChange={(e) => setBogus(e.target.value)} />
          <Btn onClick={() => void run("P4", "history held+bogus", () => P.p4(ctx, accounts, bogus))}>P4 run</Btn>
        </div>

        <h3 style={S.h}>P5 storage</h3>
        <div style={S.row}>
          <Btn onClick={() => void run("P5", "write 50k/100k/200k/max/max+1/300k + key rules", () => P.p5Write(ctx))}>P5 write sizes</Btn>
          <Btn onClick={() => void run("P5", "verify persisted", () => P.p5Verify(ctx))}>P5 verify persisted</Btn>
          <Btn onClick={() => void run("P5", "clean p5 keys", () => P.p5Clean(ctx))}>P5 clean</Btn>
          <span>computed max value length: {P.p5MaxLen()}</span>
        </div>

        <h3 style={S.h}>P6 goals</h3>
        <div style={S.row}>
          <Btn onClick={() => void run("P6", "getAll + getFunding", () => P.p6Read(ctx))}>P6 read goals + funding</Btn>
          <select style={S.input} value={goalId} onChange={(e) => setGoalId(e.target.value)}>
            <option value="">(goal)</option>
            {goals.map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}
          </select>
          <select style={S.input} value={fundingAccountId} onChange={(e) => setFundingAccountId(e.target.value)}>
            <option value="">(funding account)</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <input style={{ ...S.input, width: 50 }} value={sharePct} onChange={(e) => setSharePct(e.target.value)} />%
          <Btn
            disabled={!goal || !goalScratchOk || !fundingAccountId}
            title="Enabled only for goals titled SCRATCH-*"
            onClick={() =>
              void guardedWrite(
                `goals.saveFunding on "${goal?.title}" with ${sharePct}% from account ${fundingAccountId}`,
                goalScratchOk && !!goal,
                () => P.p6SaveFunding(ctx, goal!, fundingAccountId, Number(sharePct)),
                "P6",
                "saveFunding",
              )()
            }
          >
            P6 saveFunding (SCRATCH- goals only)
          </Btn>
        </div>

        <h3 style={S.h}>P7 income</h3>
        <div style={S.row}><Btn onClick={() => void run("P7", "getIncomeSummary", () => P.p7(ctx))}>P7 income summary</Btn></div>

        <h3 style={S.h}>P8 activity candidates (writes, SCRATCH- transactions-mode account only)</h3>
        <div style={S.row}>
          BUY+DEPOSIT price: <input style={{ ...S.input, width: 70 }} value={price} onChange={(e) => setPrice(e.target.value)} />
          {P.P8_CANDIDATES.map((c) => (
            <Btn
              key={c.id}
              disabled={!scratchOk || !account || !holding}
              onClick={() =>
                void guardedWrite(
                  `${c.label} on account "${account?.name}" for ${holding?.instrument?.symbol}`,
                  scratchOk && !!account && !!holding,
                  () => P.p8Run(ctx, c.id, account!, holding!, Number(price)),
                  "P8",
                  c.label,
                )()
              }
            >
              {c.label}
            </Btn>
          ))}
        </div>
        <div>Each run snapshots before, creates, waits 3 s, snapshots after, and logs the diff. Created activities must be deleted in the app UI afterwards.</div>

        <h3 style={S.h}>P9 snapshot state (read-only; do the mode switch in the app UI)</h3>
        <div style={S.row}>
          <input style={S.input} value={snapLabel} onChange={(e) => setSnapLabel(e.target.value)} />
          <Btn
            disabled={!account}
            onClick={() =>
              void run("P9", `snapshot ${snapLabel}`, async () => {
                const s = await P.snapshotState(ctx, account!.id, snapLabel);
                snaps.current.push(s);
                return s;
              })
            }
          >
            Snapshot state
          </Btn>
          <Btn
            disabled={snaps.current.length < 2}
            onClick={() => void run("P9", "diff last two snapshots", async () => { const [a, b] = lastSnaps(); return P.diffSnapshots(a, b); })}
          >
            Diff last two (this session)
          </Btn>
        </div>

        <h3 style={S.h}>P10 permissions</h3>
        <div style={S.row}><Btn onClick={() => void run("P10", "undeclared settings.get", () => P.p10(ctx))}>P10 call undeclared function</Btn></div>

        <h3 style={S.h}>Results ({results.length})</h3>
        <div style={S.row}>
          <Btn onClick={async () => { const t = toMarkdown(results); setExportText(t); setStatus(await copyText(t)); }}>Copy results as markdown table</Btn>
          <Btn onClick={async () => { const t = JSON.stringify(results, null, 2); setExportText(t); setStatus(await copyText(t)); }}>Export JSON (clipboard)</Btn>
          <Btn onClick={() => { if (window.confirm("Clear on-screen and stored results?")) { resultsRef.current = []; setResults([]); void saveResults(ctx, []); } }}>Clear results</Btn>
        </div>
        {exportText ? <textarea readOnly style={{ ...S.input, width: "100%", height: 100 }} value={exportText} /> : null}
        <div>
          {[...results].reverse().map((r, i) => (
            <div key={`${r.timestamp}-${i}`} style={{ ...S.box, borderColor: r.ok ? "#4a8" : "#c44" }}>
              <b>{r.probe}</b> {r.label} - {r.ok ? "ok" : "FAIL"} - {r.durationMs} ms - {r.timestamp} ({r.variant})
              <pre style={S.pre}>{r.ok ? JSON.stringify(r.data, null, 1) : `${r.error?.name}: ${r.error?.message}`}</pre>
            </div>
          ))}
        </div>
      </div>
    );
  };
}
