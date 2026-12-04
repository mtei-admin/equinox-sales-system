"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Card } from "@/components/page-header";
import { inputClassName } from "@/components/form-field";
import type { ImportPreview, ParsedRow } from "@/lib/imports/preview";

type PreviewAction = (formData: FormData) => Promise<
  { ok: true; preview: ImportPreview; draft: ParsedRow[]; mode: "create" | "upsert" } | { ok: false; error: string }
>;
type CommitAction = (formData: FormData) => Promise<
  { ok: true; created: number; updated: number; unchanged: number } | { ok: false; error: string; preview?: ImportPreview }
>;

const ACTION_LABEL = {
  create: "Create",
  update: "Update",
  unchanged: "No change",
  error: "Error",
} as const;

export function MasterImportForm({
  kindLabel,
  templateHref,
  listHref,
  previewAction,
  commitAction,
}: {
  kindLabel: string;
  templateHref: string;
  listHref: string;
  previewAction: PreviewAction;
  commitAction: CommitAction;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<"create" | "upsert">("create");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [draft, setDraft] = useState<ParsedRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onPreview(formData: FormData) {
    setPending(true);
    setError(null);
    setSaved(null);
    formData.set("mode", mode);
    const result = await previewAction(formData);
    setPending(false);
    if (!result.ok) {
      setPreview(null);
      setDraft(null);
      setError(result.error);
      return;
    }
    setPreview(result.preview);
    setDraft(result.draft);
    setMode(result.mode);
  }

  async function onCommit() {
    if (!draft || !preview?.canCommit) return;
    setPending(true);
    setError(null);
    const body = new FormData();
    body.set("mode", mode);
    body.set("draft", JSON.stringify(draft));
    const result = await commitAction(body);
    setPending(false);
    if (!result.ok) {
      if (result.preview) setPreview(result.preview);
      setError(result.error);
      return;
    }
    setSaved(`Saved ${result.created} created, ${result.updated} updated, ${result.unchanged} unchanged.`);
    router.push(listHref);
    router.refresh();
  }

  return (
    <div className="space-y-4">
      <Card className="p-5">
        <form action={onPreview} className="space-y-4">
          <div className="flex flex-wrap gap-4 text-sm">
            <label className="flex items-center gap-2">
              <input type="radio" name="mode-choice" checked={mode === "create"} onChange={() => setMode("create")} />
              Create only
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" name="mode-choice" checked={mode === "upsert"} onChange={() => setMode("upsert")} />
              Create and update
            </label>
          </div>
          <p className="text-sm text-eq-slate">
            Create only is the default. Matched {kindLabel.toLowerCase()} rows are not saved until you choose Create and update.
            A blank cell keeps the current value. Type CLEAR to remove an optional value.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <input className={inputClassName} type="file" name="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required />
            <button type="submit" disabled={pending} className="rounded-md bg-eq-navy px-4 py-2 text-sm text-white disabled:opacity-60">
              {pending ? "Checking…" : "Preview"}
            </button>
            <a className="text-sm font-medium text-eq-navy underline" href={templateHref}>Download template</a>
          </div>
        </form>
        {error ? <p className="mt-3 text-sm text-rose-700">{error}</p> : null}
        {saved ? <p className="mt-3 text-sm text-eq-slate">{saved}</p> : null}
      </Card>
      {preview ? (
        <Card className="p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-eq-slate">{preview.message ?? "Review each row, then save the batch."}</p>
            <button
              type="button"
              disabled={pending || !preview.canCommit}
              onClick={onCommit}
              className="rounded-md bg-eq-navy px-4 py-2 text-sm text-white disabled:opacity-60"
            >
              {pending ? "Saving…" : "Save import"}
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-wide text-eq-slate">
                <tr>
                  <th className="py-2 pr-3">Row</th>
                  <th className="py-2 pr-3">Result</th>
                  <th className="py-2 pr-3">Identifier</th>
                  <th className="py-2">Details</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((row) => (
                  <tr key={row.row} className="border-t border-eq-line align-top">
                    <td className="py-2 pr-3">{row.row}</td>
                    <td className="py-2 pr-3">{ACTION_LABEL[row.action]}</td>
                    <td className="py-2 pr-3 font-mono text-xs">{row.id ?? "—"}</td>
                    <td className="py-2">
                      {row.errors.length > 0
                        ? row.errors.map((issue) => (
                            <p key={`${issue.field}-${issue.message}`}>{issue.field}: {issue.message}</p>
                          ))
                        : row.note ?? (row.action === "update" && mode === "create" ? "Not saved while the import is Create only." : "—")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}
    </div>
  );
}
