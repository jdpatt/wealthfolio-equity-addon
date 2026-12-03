import { useState } from "react";
import { Button, Card, CardContent, Label, Textarea } from "@wealthfolio/ui";
import { describeError, previewImport, type ImportPreview } from "../viewModel";
import type { Runtime } from "../runtime";
import { copyText, Notice, type NoticeKind, SelectField } from "./parts";
import type { Actions } from "./types";

type Mode = "replace" | "merge";
type Msg = { kind: NoticeKind; text: string } | null;

/** JSON export/copy, import with preview, repair index. Buttons are type="button": it lives inside the settings form. */
export function DataPanel({ runtime, actions }: { runtime: Runtime; actions: Actions }) {
  const [exportText, setExportText] = useState("");
  const [exportMsg, setExportMsg] = useState<Msg>(null);
  const [importText, setImportText] = useState("");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [mode, setMode] = useState<Mode>("replace");
  const [armed, setArmed] = useState(false);
  const [importMsg, setImportMsg] = useState<Msg>(null);
  const [repairMsg, setRepairMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);

  const doExport = async () => {
    try {
      const text = await runtime.repo.exportJson();
      setExportText(text);
      setExportMsg({ kind: "info", text: `Export ready (${text.length.toLocaleString("en-US")} characters).` });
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
      <section className="space-y-3" aria-labelledby="data-export">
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
          <Button type="button" variant="outline" disabled={!exportText} onClick={() => void copyText(exportText).then((t) => setExportMsg({ kind: "info", text: t }))}>
            Copy
          </Button>
        </div>
        {exportMsg ? <Notice kind={exportMsg.kind}>{exportMsg.text}</Notice> : null}
        <div className="space-y-1.5">
          <Label htmlFor="equity-export-json">Export JSON</Label>
          <Textarea id="equity-export-json" readOnly rows={6} className="font-mono text-xs" value={exportText} />
        </div>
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

      <section className="space-y-3" aria-labelledby="data-repair">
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
