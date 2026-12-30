import { useState } from "react";
import { Button, Card, CardContent, Label, Textarea } from "@wealthfolio/ui";
import { fmtCount } from "../format";
import { describeError, previewImport, type ImportPreview } from "../viewModel";
import type { Runtime, Toasts } from "../runtime";
import { COPIED, copyText, Notice, SelectField } from "./parts";
import type { Actions } from "./types";

type Mode = "replace" | "merge";
/** Builds the tax snapshot JSON for a year; null when the records could not be loaded. */
export type TaxSnapshotFn = ((year: number) => string) | null;

/** Tax snapshot, JSON export/copy, import with preview, repair index. Buttons are type="button": it lives inside the settings form. */
export function DataPanel({ runtime, actions, taxSnapshot, onImported }: { runtime: Runtime; onImported: () => void; actions: Actions; taxSnapshot: TaxSnapshotFn }) {
  const [exportText, setExportText] = useState("");
  const [importText, setImportText] = useState("");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [mode, setMode] = useState<Mode>("replace");
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const thisYear = Number(runtime.today().slice(0, 4));
  const [taxYear, setTaxYear] = useState(String(thisYear));
  const [taxText, setTaxText] = useState("");

  const doTaxSnapshot = () => {
    if (!taxSnapshot) return;
    try {
      const text = taxSnapshot(Number(taxYear));
      setTaxText(text);
      runtime.toast.info(`Tax snapshot for ${taxYear} ready.`);
    } catch (e) {
      runtime.toast.error(describeError(e));
    }
  };

  const doExport = async () => {
    try {
      const text = await runtime.repo.exportJson();
      setExportText(text);
      runtime.toast.info(`Export ready (${fmtCount(text.length)} characters).`);
    } catch (e) {
      runtime.toast.error(describeError(e));
    }
  };

  const doImport = async () => {
    setBusy(true);
    try {
      await runtime.repo.importAll(importText, { mode });
      await actions.reload();
      runtime.toast.success(`Imported (${mode}).`);
      setPreview(null);
      setArmed(false);
      onImported();
    } catch (e) {
      runtime.toast.error(describeError(e));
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
      runtime.toast.success(
        `Index rebuilt. Awards added ${r.addedAwards.length}, removed ${r.removedAwards.length}; offerings added ${r.addedOfferings.length}, removed ${r.removedOfferings.length}; sale years with data: ${r.saleYears.join(", ") || "none"}.`,
      );
    } catch (e) {
      runtime.toast.error(describeError(e));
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
            RSU vests and ESPP sales for one year, for a tax tool: recorded vests with income and tax withheld, the vests still to come with shares, an estimated price and your withholding election, and each ESPP sale with the ordinary income it recognizes. Vests after the "Exclude after" date in Settings are left out; an ESPP sale counts once it is mapped to its purchase.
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
                }}
              />
              <Button type="button" onClick={doTaxSnapshot}>
                Generate snapshot
              </Button>
              <CopyButton text={taxText} toast={runtime.toast} />
            </div>
            <JsonOutput id="equity-tax-json" label="Tax snapshot JSON" text={taxText} />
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
          <CopyButton text={exportText} toast={runtime.toast} />
        </div>
        <JsonOutput id="equity-export-json" label="Export JSON" text={exportText} />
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
      </section>
    </div>
  );
}

function CopyButton({ text, toast }: { text: string; toast: Toasts }) {
  return (
    <Button type="button" variant="outline" disabled={!text} onClick={() => void copyText(text).then((t) => (t === COPIED ? toast.success(t) : toast.warning(t)))}>
      Copy
    </Button>
  );
}

/** Generated JSON, read-only. */
function JsonOutput({ id, label, text }: { id: string; label: string; text: string }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Textarea id={id} readOnly rows={6} className="font-mono text-xs" value={text} />
    </div>
  );
}
