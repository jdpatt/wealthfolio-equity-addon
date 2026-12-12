import { useState } from "react";
import { Button, Card, CardContent, Label, Textarea } from "@wealthfolio/ui";
import { fmtCount } from "../format";
import { describeError, previewImport, type ImportPreview } from "../viewModel";
import type { Runtime } from "../runtime";
import { copyText, Notice, type NoticeKind, SelectField } from "./parts";
import type { Actions } from "./types";

type Mode = "replace" | "merge";
/** Builds the tax snapshot JSON for a year; null when the records could not be loaded. */
export type TaxSnapshotFn = ((year: number) => string) | null;
type Msg = { kind: NoticeKind; text: string } | null;

/** Tax snapshot, JSON export/copy, import with preview, repair index. Buttons are type="button": it lives inside the settings form. */
export function DataPanel({ runtime, actions, taxSnapshot }: { runtime: Runtime; actions: Actions; taxSnapshot: TaxSnapshotFn }) {
  const [exportText, setExportText] = useState("");
  const [exportMsg, setExportMsg] = useState<Msg>(null);
  const [importText, setImportText] = useState("");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [mode, setMode] = useState<Mode>("replace");
  const [armed, setArmed] = useState(false);
  const [importMsg, setImportMsg] = useState<Msg>(null);
  const [repairMsg, setRepairMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);
  const thisYear = Number(runtime.today().slice(0, 4));
  const [taxYear, setTaxYear] = useState(String(thisYear));
  const [taxText, setTaxText] = useState("");
  const [taxMsg, setTaxMsg] = useState<Msg>(null);

  const doTaxSnapshot = () => {
    if (!taxSnapshot) return;
    try {
      const text = taxSnapshot(Number(taxYear));
      setTaxText(text);
      setTaxMsg({ kind: "info", text: `Tax snapshot for ${taxYear} ready.` });
    } catch (e) {
      setTaxMsg({ kind: "error", text: describeError(e) });
    }
  };

  const doExport = async () => {
    try {
      const text = await runtime.repo.exportJson();
      setExportText(text);
      setExportMsg({ kind: "info", text: `Export ready (${fmtCount(text.length)} characters).` });
    } catch (e) {
      setExportMsg({ kind: "error", text: describeError(e) });
    }
  };

  const doImport = async () => {
    setBusy(true);
    try {
      await runtime.repo.importAll(importText, { mode });
      await actions.reload();
      setImportMsg({ kind: "success", text: `Imported (${mode}).` });
      setPreview(null);
      setArmed(false);
    } catch (e) {
      setImportMsg({ kind: "error", text: describeError(e) });
    } finally {
      setBusy(false);
    }
  };

  const doRepair = async () => {
    setBusy(true);
    try {
      const year = new Date().getFullYear();
      const saleYears = Array.from({ length: 14 }, (_, i) => year - 10 + i);
      const r = await runtime.repo.repairIndex({ saleYears });
      await actions.reload();
      setRepairMsg({
        kind: "success",
        text: `Index rebuilt. Awards added ${r.addedAwards.length}, removed ${r.removedAwards.length}; offerings added ${r.addedOfferings.length}, removed ${r.removedOfferings.length}; sale years with data: ${Object.keys(r.saleChunks).join(", ") || "none"}.`,
      });
    } catch (e) {
      setRepairMsg({ kind: "error", text: describeError(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="space-y-3" aria-labelledby="data-tax">
        <div>
          <h3 id="data-tax" className="text-sm font-semibold">
            Tax snapshot
          </h3>
          <p className="text-muted-foreground text-xs">
            RSU vests and ESPP sales for one year, for a tax tool: recorded vests with income and tax withheld, the vests still to come with shares, an estimated price and your withholding election, and each ESPP sale with the ordinary income it recognizes. Vests after your leave date are left out; an ESPP sale counts once it is mapped to its purchase.
            Generate it again before each estimated tax payment, since the estimates use today's price.
          </p>
        </div>
        {taxSnapshot ? (
          <>
            <div className="flex flex-wrap items-end gap-2">
              <SelectField
                label="Tax year"
                value={taxYear}
                options={[thisYear, thisYear + 1].map((y) => ({ value: String(y), label: String(y) }))}
                onChange={(v) => {
                  setTaxYear(v);
                  setTaxText("");
                  setTaxMsg(null);
                }}
              />
              <Button type="button" onClick={doTaxSnapshot}>
                Generate snapshot
              </Button>
              <CopyButton text={taxText} onCopied={setTaxMsg} />
            </div>
            <JsonOutput id="equity-tax-json" label="Tax snapshot JSON" text={taxText} msg={taxMsg} />
          </>
        ) : (
          <Notice kind="info">Available once your records load.</Notice>
        )}
      </section>

      <section className="border-t pt-5 space-y-3" aria-labelledby="data-export">
        <div>
          <h3 id="data-export" className="text-sm font-semibold">
            Export
          </h3>
          <p className="text-muted-foreground text-xs">A full JSON backup of awards, offerings, sales and settings. Uninstalling the addon deletes its stored data, so export first.</p>
        </div>
        <div className="flex gap-2">
          <Button type="button" onClick={() => void doExport()}>
            Generate export
          </Button>
          <CopyButton text={exportText} onCopied={setExportMsg} />
        </div>
        <JsonOutput id="equity-export-json" label="Export JSON" text={exportText} msg={exportMsg} />
      </section>

      <section className="space-y-3" aria-labelledby="data-import">
        <div>
          <h3 id="data-import" className="text-sm font-semibold">
            Import
          </h3>
          <p className="text-muted-foreground text-xs">Paste an export (or a fixture file). Preview first; nothing is written until you confirm.</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="equity-import-json">Import JSON</Label>
          <Textarea
            id="equity-import-json"
            rows={6}
            className="font-mono text-xs"
            value={importText}
            onChange={(e) => {
              setImportText(e.target.value);
              setPreview(null);
              setArmed(false);
            }}
          />
        </div>
        <Button
          type="button"
          variant="outline"
          disabled={!importText.trim()}
          onClick={() => {
            setArmed(false);
            setImportMsg(null);
            setPreview(previewImport(importText));
          }}
        >
          Preview import
        </Button>
        {preview ? (
          preview.ok ? (
            <Card>
              <CardContent className="space-y-3 pt-6">
                <p className="text-sm">
                  Contains {preview.awards} award{preview.awards === 1 ? "" : "s"} ({preview.vests} vests), {preview.offerings} offering{preview.offerings === 1 ? "" : "s"} (
                  {preview.purchases} purchases), {preview.sales} sale{preview.sales === 1 ? "" : "s"}, {preview.hasSettings ? "and settings" : "no settings"}.
                </p>
                <SelectField
                  label="Import mode"
                  value={mode}
                  options={[
                    { value: "replace", label: "Replace everything (records not in the file are deleted)" },
                    { value: "merge", label: "Merge (keep existing; same ids are overwritten)" },
                  ]}
                  onChange={(v) => {
                    setMode(v);
                    setArmed(false);
                  }}
                />
                {armed ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm">{mode === "replace" ? "This replaces all current data." : "This overwrites records with matching ids."} Continue?</span>
                    <Button type="button" disabled={busy} onClick={() => void doImport()}>
                      Yes, import
                    </Button>
                    <Button type="button" variant="outline" onClick={() => setArmed(false)}>
                      Cancel
                    </Button>
                  </div>
                ) : (
                  <Button type="button" onClick={() => setArmed(true)}>
                    Import...
                  </Button>
                )}
              </CardContent>
            </Card>
          ) : (
            <Notice kind="error">{preview.error}</Notice>
          )
        ) : null}
        {importMsg ? <Notice kind={importMsg.kind}>{importMsg.text}</Notice> : null}
      </section>

      <section className="border-t pt-5 space-y-3" aria-labelledby="data-repair">
        <div>
          <h3 id="data-repair" className="text-sm font-semibold">
            Repair
          </h3>
          <p className="text-muted-foreground text-xs">Rebuilds the storage index from the records that exist. Use it if the lists look empty or out of date. Nothing is deleted except dangling index entries.</p>
        </div>
        <Button type="button" variant="outline" disabled={busy} onClick={() => void doRepair()}>
          Repair index
        </Button>
        {repairMsg ? <Notice kind={repairMsg.kind}>{repairMsg.text}</Notice> : null}
      </section>
    </div>
  );
}

function CopyButton({ text, onCopied }: { text: string; onCopied: (m: Msg) => void }) {
  return (
    <Button type="button" variant="outline" disabled={!text} onClick={() => void copyText(text).then((t) => onCopied({ kind: "info", text: t }))}>
      Copy
    </Button>
  );
}

/** Generated JSON, read-only, with the last generate or copy message above it. */
function JsonOutput({ id, label, text, msg }: { id: string; label: string; text: string; msg: Msg }) {
  return (
    <>
      {msg ? <Notice kind={msg.kind}>{msg.text}</Notice> : null}
      <div className="space-y-1.5">
        <Label htmlFor={id}>{label}</Label>
        <Textarea id={id} readOnly rows={6} className="font-mono text-xs" value={text} />
      </div>
    </>
  );
}
