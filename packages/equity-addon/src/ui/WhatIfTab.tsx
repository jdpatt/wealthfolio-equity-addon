import { useEffect, useState } from "react";
import { isIsoDate } from "equity-core";
import { fmtMoney, fmtShares } from "../format";
import { describeError, goalGap, yearlySeries, type GoalLite } from "../viewModel";
import { Btn, Message, S, SelectInput, TextInput } from "./kit";
import type { TabProps } from "./types";

export function WhatIfTab({ data, pricing, actions, runtime }: TabProps) {
  const [leave, setLeave] = useState(data.settings.leaveDate ?? "");
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [goals, setGoals] = useState<GoalLite[] | null>(null);
  const [goalErr, setGoalErr] = useState<string | null>(null);
  const [goalId, setGoalId] = useState("");

  useEffect(() => {
    let live = true;
    runtime
      .listGoals()
      .then((g) => {
        if (!live) return;
        setGoals(g);
        setGoalId((cur) => cur || g[0]?.id || "");
      })
      .catch((e) => live && setGoalErr(describeError(e)));
    return () => {
      live = false;
    };
  }, [runtime]);

  const series = yearlySeries(data.awards, data.offerings, pricing);
  const goal = goals?.find((g) => g.id === goalId) ?? null;
  const gap = goal ? goalGap(goal) : null;
  const afterEquity = gap != null ? Math.max(0, gap - series.totalNetValue) : null;
  const cur = goal?.currency ?? "";

  const saveLeave = async (value: string) => {
    if (value && !isIsoDate(value)) {
      setMsg({ kind: "error", text: "Leave date must be a valid date." });
      return;
    }
    try {
      await actions.saveSettings({ ...data.settings, leaveDate: value || null });
      setMsg({ kind: "ok", text: value ? `Leave date set to ${value}.` : "Leave date cleared." });
    } catch (e) {
      setMsg({ kind: "error", text: describeError(e) });
    }
  };

  return (
    <div>
      <p style={S.muted}>Read-only what-if. Nothing here changes Wealthfolio or its goals.</p>
      <div style={S.row}>
        <TextInput label="Leave date (ignore vests and purchases after)" type="date" value={leave} onChange={setLeave} width={300} />
        <Btn primary onClick={() => void saveLeave(leave)}>
          Apply leave date
        </Btn>
        <Btn
          onClick={() => {
            setLeave("");
            void saveLeave("");
          }}
        >
          Clear leave date
        </Btn>
      </div>
      {msg ? <Message kind={msg.kind}>{msg.text}</Message> : null}

      <h2 style={S.h2}>Expected equity income by year</h2>
      {series.years.length === 0 ? (
        <Message kind="note">No expected vests or purchases after today{data.settings.leaveDate ? ` and on or before ${data.settings.leaveDate}` : ""}.</Message>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table style={S.table}>
            <thead>
              <tr>
                {["Year", "RSU vests", "RSU gross income", "RSU net shares", "RSU net cash value", "ESPP purchases", "ESPP shares", "ESPP income (discount)", "Total income"].map((h, i) => (
                  <th key={h} scope="col" style={{ ...S.th, ...(i > 0 ? S.num : {}) }}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {series.years.map((y) => (
                <tr key={y.year}>
                  <td style={S.td}>{y.year}</td>
                  <td style={{ ...S.td, ...S.num }}>{y.rsuCount}</td>
                  <td style={{ ...S.td, ...S.num }}>{fmtMoney(y.rsuGross)}</td>
                  <td style={{ ...S.td, ...S.num }}>{fmtShares(y.rsuNetShares)}</td>
                  <td style={{ ...S.td, ...S.num }}>{fmtMoney(y.rsuNetCash)}</td>
                  <td style={{ ...S.td, ...S.num }}>{y.esppCount}</td>
                  <td style={{ ...S.td, ...S.num }}>{fmtShares(y.esppShares)}</td>
                  <td style={{ ...S.td, ...S.num }}>{fmtMoney(y.esppIncome)}</td>
                  <td style={{ ...S.td, ...S.num }}>
                    <strong>{fmtMoney(y.totalIncome)}</strong>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" style={S.th}>
                  Total
                </th>
                <td colSpan={7} />
                <td style={{ ...S.td, ...S.num }}>
                  <strong>{fmtMoney(series.totalIncome)}</strong>
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      <div style={S.muted}>
        {data.settings.leaveDate ? `Leave date ${data.settings.leaveDate}: ` : "No leave date set: "}excludes {series.excludedCount} event{series.excludedCount === 1 ? "" : "s"} after leave date.
        Prices follow your price mode ({data.settings.priceMode}). ESPP income is the discount at purchase, a rough proxy.
      </div>

      <h2 style={S.h2}>Goal</h2>
      {goalErr ? <Message kind="notice">Could not read goals: {goalErr}</Message> : null}
      {goals && goals.length === 0 ? <Message kind="note">No goals found in Wealthfolio.</Message> : null}
      {goals && goals.length > 0 ? (
        <>
          <div style={S.row}>
            <SelectInput label="Goal" value={goalId} options={goals.map((g) => ({ value: g.id, label: g.title }))} onChange={setGoalId} width={300} />
          </div>
          {goal ? (
            <div style={S.card}>
              <div style={S.row}>
                <Stat label="Target" value={goal.targetAmount != null ? `${fmtMoney(goal.targetAmount)} ${cur}` : "n/a"} />
                <Stat label="Current value" value={goal.currentValue != null ? `${fmtMoney(goal.currentValue)} ${cur}` : "n/a"} />
                <Stat label="Gap to goal" value={gap != null ? `${fmtMoney(gap)} ${cur}` : "n/a"} />
                <Stat label="Gap after expected equity" value={afterEquity != null ? `${fmtMoney(afterEquity)} ${cur}` : "n/a"} />
              </div>
              <div style={S.muted}>
                Gap = target minus current value. &quot;After expected equity&quot; subtracts the rough net value of the expected equity above
                ({fmtMoney(series.totalNetValue)}); it ignores growth, tax and the goal&apos;s own projection{goal.targetDate ? ` (target date ${goal.targetDate})` : ""}.
                Equity amounts are in your equity currency, assumed to match the goal currency.
              </div>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ minWidth: 140 }}>
      <div style={{ fontSize: 12, ...S.muted }}>{label}</div>
      <div style={{ fontSize: 17, fontWeight: 600 }}>{value}</div>
    </div>
  );
}
