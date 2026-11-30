"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { Check, FileText, RotateCcw } from "lucide-react";
import { LoadingIcon } from "@/app/components/loading-icon";
import { updateManagerPdfTemplateAction } from "@/app/settings/actions";

export type PdfTemplateColumn = { id: string; number: string; label: string };
export type PdfTemplateGridRow = {
  managerId: string;
  name: string;
  off: string[];
  /** Résumés made with each template in the last 30 days. */
  used: Record<string, number>;
};

// Settings → Managers: pick a Manager, then click a template's page to switch it on or off for that
// Manager's Generation rotation (off = never used for their new résumés). Each card shows the
// template's real first page in miniature. Saves at once; at least one template stays on.
export function PdfTemplateGrid({ columns, rows }: { columns: PdfTemplateColumn[]; rows: PdfTemplateGridRow[] }) {
  const [offs, setOffs] = useState<Record<string, string[]>>(() => Object.fromEntries(rows.map((row) => [row.managerId, row.off])));
  const [selectedId, setSelectedId] = useState(rows[0]?.managerId ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  const change = (managerId: string, template: string, on: boolean) => {
    const before = offs[managerId] ?? [];
    const after = template === "all" ? [] : on ? before.filter((item) => item !== template) : [...before, template];
    if (after.length >= columns.length) {
      setError("At least one template must stay on.");
      return;
    }
    setError(null);
    setOffs((current) => ({ ...current, [managerId]: after }));
    setBusy(template);
    const form = new FormData();
    form.set("managerId", managerId);
    form.set("template", template);
    form.set("on", String(on));
    startTransition(async () => {
      const result = await updateManagerPdfTemplateAction({ error: null, success: null }, form);
      if (result.error) {
        setOffs((current) => ({ ...current, [managerId]: before }));
        setError(result.error);
      }
      setBusy(null);
    });
  };

  const onCount = (managerId: string) => columns.length - (offs[managerId]?.length ?? 0);
  const selected = rows.find((row) => row.managerId === selectedId);
  const off = selected ? offs[selected.managerId] ?? [] : [];

  return (
    <section className="mt-6 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-linear-to-r from-indigo-50/70 via-white to-violet-50/50 px-5 py-4">
        <div className="flex items-center gap-3">
          <span className="flex size-9 items-center justify-center rounded-xl bg-linear-to-br from-indigo-600 to-violet-500 text-white shadow-sm shadow-indigo-500/30">
            <FileText aria-hidden="true" className="size-4" />
          </span>
          <div>
            <h2 className="text-sm font-semibold text-slate-900">PDF templates</h2>
            <p className="text-xs text-slate-500">Choose a Manager, then click a template to switch it on or off for their résumés.</p>
          </div>
        </div>
        {selected && (
          <button
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 transition hover:border-indigo-300 hover:text-indigo-700 disabled:opacity-40"
            disabled={busy !== null || off.length === 0}
            onClick={() => change(selected.managerId, "all", true)}
            type="button"
          >
            {busy === "all" ? <LoadingIcon className="size-3.5" /> : <RotateCcw aria-hidden="true" className="size-3.5" />}
            All on for {selected.name}
          </button>
        )}
      </header>

      {rows.length === 0 ? (
        <p className="px-5 py-6 text-center text-xs text-slate-500">No active Managers</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2 border-b border-slate-100 px-5 py-3">
            {rows.map((row) => {
              const active = row.managerId === selectedId;
              const count = onCount(row.managerId);
              return (
                <button
                  aria-pressed={active}
                  className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-medium transition ${active
                    ? "border-transparent bg-linear-to-r from-indigo-600 to-violet-500 text-white shadow-sm shadow-indigo-500/30"
                    : "border-slate-200 text-slate-600 hover:border-indigo-300 hover:text-indigo-700"}`}
                  key={row.managerId}
                  onClick={() => { setSelectedId(row.managerId); setError(null); }}
                  type="button"
                >
                  {row.name}
                  <span className={`rounded-full px-1.5 py-px text-[10px] tabular-nums ${active ? "bg-white/20" : "bg-slate-100 text-slate-500"}`}>
                    {count}/{columns.length}
                  </span>
                </button>
              );
            })}
          </div>

          {selected && (
            <div className="px-5 py-5">
              <div className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-slate-500">
                <span>
                  <b className="font-semibold text-slate-800">{selected.name}</b>:{" "}
                  {off.length === 0 ? "all templates in rotation" : `${columns.length - off.length} of ${columns.length} templates in rotation`}
                </span>
                <span>The number under a page is the résumés made with it in the last 30 days.</span>
                {error && <span className="font-medium text-rose-600" role="alert">{error}</span>}
              </div>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-4">
                {columns.map((column) => {
                  const on = !off.includes(column.id);
                  const used = selected.used[column.id] ?? 0;
                  return (
                    <button
                      aria-label={`${column.label} for ${selected.name}: ${on ? "in rotation" : "not used"}`}
                      aria-pressed={on}
                      className={`group/tpl relative flex flex-col items-center gap-2.5 rounded-xl border-2 p-3 outline-none transition duration-150 focus-visible:ring-2 focus-visible:ring-indigo-400 disabled:cursor-wait ${on
                        ? "border-indigo-500 bg-indigo-50/60 shadow-md shadow-indigo-500/10"
                        : "border-dashed border-slate-200 hover:border-indigo-300"}`}
                      disabled={busy !== null}
                      key={column.id}
                      onClick={() => change(selected.managerId, column.id, !on)}
                      title={on ? "In rotation: click to stop using it" : "Not used: click to add it"}
                      type="button"
                    >
                      <span className={`absolute right-2 top-2 z-10 flex size-6 items-center justify-center rounded-full ${on
                        ? "bg-linear-to-br from-indigo-600 to-violet-500 text-white shadow-sm"
                        : "border border-slate-300 bg-white text-transparent"}`}
                      >
                        {busy === column.id ? <LoadingIcon className="size-3.5 text-indigo-500" /> : <Check aria-hidden="true" className="size-3.5" />}
                      </span>
                      <TemplateThumb faded={!on} label={column.label} template={column.id} />
                      <span className="flex w-full items-center justify-between gap-2 text-xs">
                        <span className={`font-semibold ${on ? "text-slate-900" : "text-slate-400"}`}>Template {column.number}</span>
                        <span className={`tabular-nums ${used > 0 ? "text-slate-500" : "text-slate-300"}`} title="Résumés in the last 30 days">{used}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}

// Each card shows the template's real first page, drawn by the same HTML template the PDFs print with
// (public/resume-templates) from its sample résumé, shrunk to the card: the true layout, no readable
// text. The sample is fetched once for all cards.
const PAGE_WIDTH = 793.7;
const PAGE_HEIGHT = 1122.52;
const THUMB_WIDTH = 120;
const THUMB_SCALE = THUMB_WIDTH / PAGE_WIDTH;
// A light blur turns the words into soft bars; the header, colours, rules and columns stay clear.
const TEXT_BLUR = 0.45;
let sampleResume: Promise<unknown> | null = null;
const loadSampleResume = () => {
  sampleResume ??= fetch("/resume-templates/data/default.json").then((response) => {
    if (!response.ok) throw new Error("sample");
    return response.json();
  }).catch((error: unknown) => {
    sampleResume = null;
    throw error;
  });
  return sampleResume;
};

function TemplateThumb({ template, label, faded }: { template: string; label: string; faded: boolean }) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [drawn, setDrawn] = useState(false);

  useEffect(() => {
    function receive(event: MessageEvent) {
      if (event.source !== frameRef.current?.contentWindow || event.origin !== window.location.origin) return;
      const message = event.data as { type?: unknown; ok?: unknown } | null;
      if (message?.type === "QTS_RESUME_TEMPLATE_RENDERED" && message.ok === true) setDrawn(true);
    }
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, []);

  const draw = (frame: HTMLIFrameElement) => {
    loadSampleResume().then((document) => {
      frame.contentWindow?.postMessage(
        { type: "QTS_RESUME_TEMPLATE_RENDER", requestId: "1", document, template },
        window.location.origin,
      );
    }).catch(() => undefined);
  };

  return (
    <span
      aria-hidden="true"
      className={`theme-light relative block overflow-hidden rounded-[3px] bg-white shadow-md ring-1 ring-slate-900/10 transition ${faded ? "opacity-35" : ""} ${drawn ? "" : "animate-pulse"}`}
      style={{ width: THUMB_WIDTH, height: PAGE_HEIGHT * THUMB_SCALE, filter: `blur(${TEXT_BLUR}px)${faded ? " grayscale(1)" : ""}` }}
    >
      <iframe
        className="pointer-events-none absolute left-0 top-0 origin-top-left border-0"
        loading="lazy"
        onLoad={(event) => draw(event.currentTarget)}
        ref={frameRef}
        src="/resume-templates/resume.html?embed=1&view=pages"
        style={{ width: PAGE_WIDTH, height: PAGE_HEIGHT, transform: `scale(${THUMB_SCALE})`, opacity: drawn ? 1 : 0 }}
        tabIndex={-1}
        title={`${label} preview`}
      />
    </span>
  );
}
