import { useState } from "react";
import { describeError, previewImport, type ImportPreview } from "../viewModel";
import type { Runtime } from "../runtime";
import { Btn, copyText, Message, S } from "./kit";
import type { Actions } from "./types";

type Mode = "replace" | "merge";

export function DataTab({ runtime, actions }: { runtime: Runtime; actions: Actions }) {
  const [exportText, setExportText] = useState("");
  const [exportMsg, setExportMsg] = useState<{ kind: "ok" | "error" | "note"; text: string } | null>(null);
  const [importText, setImportText] = useState("");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [mode, setMode] = useState<Mode>("replace");
  const [armed, setArmed] = useState(false);
  const [importMsg, setImportMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [repairMsg, setRepairMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const doExport = async () => {
    try {
      const text = await runtime.repo.exportJson();
      setExportText(text);
      setExportMsg({ kind: "note", text: `Export ready (${text.length.toLocaleString("en-US")} characters).` });
    } catch (e) {
      setExportMsg({ kind: "error", text: describeError(e) });
    }
  };

  const doCopy = async () => {
    if (!exportText) return;
    setExportMsg({ kind: "note", text: await copyText(exportText) });
  };

  const doPreview = () => {
    setArmed(false);
    setImportMsg(null);
    setPreview(previewImport(importText));
  };

  const doImport = async () => {
    setBusy(true);
    try {
      await runtime.repo.importAll(importText, { mode });
      await actions.reload();
      setImportMsg({ kind: "ok", text: `Imported (${mode}).` });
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
      const n = (a: string[]) => a.length;
      setRepairMsg({
        kind: "ok",
        text: `Index rebuilt. Awards added ${n(r.addedAwards)}, removed ${n(r.removedAwards)}; offerings added ${n(r.addedOfferings)}, removed ${n(r.removedOfferings)}; sale years with data: ${Object.keys(r.saleChunks).join(", ") || "none"}.`,
      });
    } catch (e) {
      setRepairMsg({ kind: "error", text: describeError(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <h2 style={S.h2}>Export</h2>
      <p style={S.muted}>A full JSON backup of awards, offerings, sales and settings. Uninstalling the addon deletes its stored data, so export first.</p>
      <div style={S.row}>
        <Btn primary onClick={() => void doExport()}>
          Generate export
        </Btn>
        <Btn onClick={() => void doCopy()} disabled={!exportText}>
          Copy
        </Btn>
      </div>
      {exportMsg ? <Message kind={exportMsg.kind}>{exportMsg.text}</Message> : null}
      <label style={S.label}>
        <span>Export JSON</span>
        <textarea readOnly style={{ ...S.input, width: "100%", height: 140, fontFamily: "monospace", fontSize: 12 }} value={exportText} />
      </label>

      <h2 style={S.h2}>Import</h2>
      <p style={S.muted}>Paste an export (or a fixture file) below. Preview first; nothing is written until you confirm.</p>
      <label style={S.label}>
        <span>Import JSON</span>
        <textarea
          style={{ ...S.input, width: "100%", height: 140, fontFamily: "monospace", fontSize: 12 }}
          value={importText}
          onChange={(e) => {
            setImportText(e.target.value);
            setPreview(null);
            setArmed(false);
          }}
        />
      </label>
      <div style={S.row}>
        <Btn onClick={doPreview} disabled={!importText.trim()}>
          Preview import
        </Btn>
      </div>
      {preview ? (
        preview.ok ? (
          <div style={S.card}>
            <div>
              Contains {preview.awards} award{preview.awards === 1 ? "" : "s"} ({preview.vests} vests), {preview.offerings} offering
              {preview.offerings === 1 ? "" : "s"} ({preview.purchases} purchases), {preview.sales} sale{preview.sales === 1 ? "" : "s"},{" "}
              {preview.hasSettings ? "and settings" : "no settings"}.
            </div>
            <fieldset style={{ border: "none", padding: 0, margin: "8px 0" }}>
              <legend style={{ fontSize: 12 }}>Import mode</legend>
              <label style={{ marginRight: 16 }}>
                <input type="radio" name="import-mode" checked={mode === "replace"} onChange={() => { setMode("replace"); setArmed(false); }} /> Replace everything
                (existing records not in the file are deleted)
              </label>
              <label>
                <input type="radio" name="import-mode" checked={mode === "merge"} onChange={() => { setMode("merge"); setArmed(false); }} /> Merge (keep existing; same ids are overwritten)
              </label>
            </fieldset>
            {armed ? (
              <div style={S.row}>
                <span>{mode === "replace" ? "This replaces all current data." : "This overwrites records with matching ids."} Continue?</span>
                <Btn primary onClick={() => void doImport()} disabled={busy}>
                  Yes, import
                </Btn>
                <Btn onClick={() => setArmed(false)}>Cancel</Btn>
              </div>
            ) : (
              <Btn primary onClick={() => setArmed(true)}>
                Import...
              </Btn>
            )}
          </div>
        ) : (
          <Message kind="error">{preview.error}</Message>
        )
      ) : null}
      {importMsg ? <Message kind={importMsg.kind}>{importMsg.text}</Message> : null}

      <h2 style={S.h2}>Repair</h2>
      <p style={S.muted}>Rebuilds the storage index from the records that exist. Use it if the lists look empty or out of date. Nothing is deleted except dangling index entries.</p>
      <div style={S.row}>
        <Btn onClick={() => void doRepair()} disabled={busy}>
          Repair index
        </Btn>
      </div>
      {repairMsg ? <Message kind={repairMsg.kind}>{repairMsg.text}</Message> : null}
    </div>
  );
}
