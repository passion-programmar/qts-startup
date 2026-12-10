"use client";

import { useEffect, useMemo, useRef, useState, useTransition, type DragEvent, type KeyboardEvent } from "react";
import { Copy, FileText, GripVertical, Play, Plus, RotateCcw, X } from "lucide-react";
import { LoadingIcon } from "@/app/components/loading-icon";
import { updateManagerPdfTemplateOrderAction } from "@/app/settings/actions";

export type PdfTemplateColumn = { id: string; number: string; label: string };
export type PdfTemplateGridRow = {
  managerId: string;
  name: string;
  /** The rotation in its order: Generation uses these templates one after another, then starts again. */
  order: string[];
  /** Résumés made with each template in the last 30 days. */
  used: Record<string, number>;
  /** When each prompt (group) last used each template, for "Next résumé". */
  recent: { groupId: string | null; template: string; last: number }[];
  /** The prompts this Manager's Generation takes turns with (their own, else Super Admin's default). */
  prompts: { groupId: string; name: string }[];
};

/**
 * The template a prompt gets next, as manager-prompt.ts picks it: the one after the last template
 * of the order this prompt used (else the Manager's last one), and after the last, the first again.
 */
function nextTemplate(order: string[], recent: PdfTemplateGridRow["recent"], groupId: string | null): string | null {
  if (order.length === 0) return null;
  const lastIn = (rows: PdfTemplateGridRow["recent"]) => rows
    .filter((row) => order.includes(row.template))
    .sort((a, b) => b.last - a.last)[0]?.template ?? null;
  const last = lastIn(recent.filter((row) => row.groupId === groupId)) ?? lastIn(recent);
  const index = last ? order.indexOf(last) : -1;
  return order[(index + 1) % order.length];
}

// Settings → Managers, PDF templates (2026-12-10): pick a Manager; the top row is their rotation in
// its order (Generation uses the templates one after another, then starts again), the bottom row the
// templates not used. Drag a card to its place, or down to stop using it; click an unused one (or
// drag it up) to add it. Keys on a rotation card: ← → move it, Delete takes it out. "Next résumé"
// marks what each prompt gets next; "Copy this order to…" gives the same order to other Managers.
// Each card shows the template's real first page in miniature. Saves at once.
export function PdfTemplateGrid({ columns, rows }: { columns: PdfTemplateColumn[]; rows: PdfTemplateGridRow[] }) {
  const [orders, setOrders] = useState<Record<string, string[]>>(() => Object.fromEntries(rows.map((row) => [row.managerId, row.order])));
  const [selectedId, setSelectedId] = useState(rows[0]?.managerId ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<number | "off" | null>(null);
  const [copyOpen, setCopyOpen] = useState(false);
  const [copyTo, setCopyTo] = useState<string[]>([]);
  const [, startTransition] = useTransition();
  const cardRefs = useRef(new Map<string, HTMLElement>());

  const selected = rows.find((row) => row.managerId === selectedId);
  const order = selected ? orders[selected.managerId] ?? [] : [];
  const unused = columns.filter((column) => !order.includes(column.id));
  const byId = useMemo(() => new Map(columns.map((column) => [column.id, column])), [columns]);
  const allInNumberOrder = columns.map((column) => column.id);
  const isNumberOrder = order.length === allInNumberOrder.length && order.every((item, index) => item === allInNumberOrder[index]);

  // What each prompt gets next, and the cards that carry the ▶ mark.
  const nextUp = selected
    ? (selected.prompts.length > 0 ? selected.prompts : [{ groupId: null as string | null, name: "" }])
      .map((prompt) => ({ name: prompt.name, template: nextTemplate(order, selected.recent, prompt.groupId) }))
      .filter((entry): entry is { name: string; template: string } => entry.template !== null)
    : [];
  const nextNames = (template: string) => nextUp.filter((entry) => entry.template === template).map((entry) => entry.name);

  const save = (managerIds: string[], after: string[], busyKey: string, done?: string) => {
    if (after.length === 0) {
      setError("At least one template must stay in the order.");
      return;
    }
    const before = Object.fromEntries(managerIds.map((id) => [id, orders[id] ?? []]));
    setError(null);
    setNotice(null);
    setOrders((current) => ({ ...current, ...Object.fromEntries(managerIds.map((id) => [id, after])) }));
    setBusy(busyKey);
    const form = new FormData();
    form.set("managerIds", JSON.stringify(managerIds));
    form.set("order", JSON.stringify(after));
    startTransition(async () => {
      const result = await updateManagerPdfTemplateOrderAction({ error: null, success: null }, form);
      if (result.error) {
        setOrders((current) => ({ ...current, ...before }));
        setError(result.error);
      } else if (done) setNotice(done);
      setBusy(null);
    });
  };
  const saveOrder = (after: string[], busyKey: string) => {
    if (selected) save([selected.managerId], after, busyKey);
  };

  // A template put at place `index` of the order (from the order or from the unused row).
  const placeAt = (template: string, index: number) => {
    const from = order.indexOf(template);
    const after = order.filter((item) => item !== template);
    const target = from >= 0 && from < index ? index - 1 : index;
    after.splice(Math.max(0, Math.min(target, after.length)), 0, template);
    if (after.join() !== order.join()) saveOrder(after, template);
  };
  const takeOut = (template: string) => {
    if (!order.includes(template)) return;
    if (order.length === 1) {
      setError("At least one template must stay in the order.");
      return;
    }
    saveOrder(order.filter((item) => item !== template), template);
  };
  const addAtEnd = (template: string) => {
    if (!order.includes(template)) saveOrder([...order, template], template);
  };

  // Drag and drop (the browser's own).
  const endDrag = () => { setDragging(null); setDropAt(null); };
  const startDrag = (event: DragEvent, template: string) => {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", template);
    setDragging(template);
  };
  const overCard = (event: DragEvent, index: number) => {
    if (!dragging) return;
    event.preventDefault();
    event.stopPropagation();
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    setDropAt(event.clientX < box.left + box.width / 2 ? index : index + 1);
  };
  const dropInRotation = (event: DragEvent) => {
    event.preventDefault();
    const template = dragging ?? event.dataTransfer.getData("text/plain");
    const index = typeof dropAt === "number" ? dropAt : order.length;
    endDrag();
    if (template && byId.has(template)) placeAt(template, index);
  };
  const dropInUnused = (event: DragEvent) => {
    event.preventDefault();
    const template = dragging ?? event.dataTransfer.getData("text/plain");
    endDrag();
    if (template) takeOut(template);
  };

  // Keys on a rotation card: ← → move it one place, Delete / Backspace takes it out.
  const onCardKey = (event: KeyboardEvent, template: string, index: number) => {
    if (busy !== null) return;
    if (event.key === "ArrowLeft" && index > 0) { event.preventDefault(); placeAt(template, index - 1); }
    else if (event.key === "ArrowRight" && index < order.length - 1) { event.preventDefault(); placeAt(template, index + 2); }
    else if (event.key === "Delete" || event.key === "Backspace") { event.preventDefault(); takeOut(template); }
  };
  // Focus follows a card moved with the keys.
  const lastMoved = busy;
  useEffect(() => {
    if (lastMoved) cardRefs.current.get(lastMoved)?.focus();
  }, [order.join(), lastMoved]); // eslint-disable-line react-hooks/exhaustive-deps

  const others = rows.filter((row) => row.managerId !== selectedId);
  const copyOrder = () => {
    if (!selected || copyTo.length === 0) return;
    const names = others.filter((row) => copyTo.includes(row.managerId)).map((row) => row.name);
    save(copyTo, order, "copy", `${selected.name}'s order copied to ${names.join(", ")}.`);
    setCopyOpen(false);
    setCopyTo([]);
  };

  const card = (template: string, place: number | null) => {
    const column = byId.get(template);
    if (!column || !selected) return null;
    const inRotation = place !== null;
    const used = selected.used[template] ?? 0;
    const next = inRotation ? nextNames(template) : [];
    const body = (
      <>
        <span className={`absolute left-2.5 top-2.5 z-10 flex size-8 items-center justify-center rounded-full text-sm font-bold tabular-nums ${inRotation
          ? "bg-linear-to-br from-indigo-600 to-violet-500 text-white shadow-sm"
          : "border border-dashed border-slate-300 bg-white text-slate-400"}`}
        >
          {busy === template ? <LoadingIcon className="size-3.5" /> : inRotation ? place + 1 : <Plus aria-hidden="true" className="size-3.5" />}
        </span>
        {next.length > 0 && (
          <span
            className="absolute right-2 top-2 z-10 inline-flex items-center gap-0.5 rounded-full bg-emerald-500 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow-sm"
            title={`Next résumé${next.filter(Boolean).length ? ` for ${next.filter(Boolean).join(", ")}` : ""}`}
          >
            <Play aria-hidden="true" className="size-2.5 fill-current" /> Next
          </span>
        )}
        <TemplateThumb faded={!inRotation} label={column.label} template={template} />
        <span className="flex w-full items-center justify-between gap-2 px-1 text-sm">
          <span className={`inline-flex items-center gap-0.5 font-semibold ${inRotation ? "text-slate-900" : "text-slate-400"}`}>
            {inRotation && <GripVertical aria-hidden="true" className="size-3.5 text-slate-300" />}
            Template {column.number}
          </span>
          <span className={`tabular-nums ${used > 0 ? "text-slate-500" : "text-slate-300"}`} title="Résumés in the last 30 days">{used}</span>
        </span>
      </>
    );
    if (!inRotation) {
      return (
        <button
          aria-label={`Add ${column.label} at the end of the order`}
          className={`relative flex flex-col items-center gap-2.5 rounded-xl border-2 border-dashed border-slate-200 p-3 outline-none transition hover:border-indigo-300 focus-visible:ring-2 focus-visible:ring-indigo-400 disabled:cursor-wait ${dragging === template ? "opacity-40" : ""}`}
          disabled={busy !== null}
          draggable={busy === null}
          key={template}
          onClick={() => addAtEnd(template)}
          onDragEnd={endDrag}
          onDragStart={(event) => startDrag(event, template)}
          ref={(node) => { if (node) cardRefs.current.set(template, node); else cardRefs.current.delete(template); }}
          title="Click (or drag up) to add it to the order"
          type="button"
        >
          {body}
        </button>
      );
    }
    return (
      <li
        aria-label={`${column.label}: number ${place + 1} of ${order.length}. Arrow keys move it, Delete takes it out.`}
        className={`group/tpl relative flex cursor-grab flex-col items-center gap-2.5 rounded-xl border-2 border-indigo-500 bg-indigo-50/60 p-3 shadow-md shadow-indigo-500/10 outline-none transition focus-visible:ring-2 focus-visible:ring-indigo-400 active:cursor-grabbing ${dragging === template ? "opacity-40" : ""}`}
        draggable={busy === null}
        key={template}
        onDragEnd={endDrag}
        onDragOver={(event) => overCard(event, place)}
        onDragStart={(event) => startDrag(event, template)}
        onDrop={(event) => { event.stopPropagation(); dropInRotation(event); }}
        onKeyDown={(event) => onCardKey(event, template, place)}
        ref={(node) => { if (node) cardRefs.current.set(template, node); else cardRefs.current.delete(template); }}
        tabIndex={0}
        title="Drag to change its place, or down to stop using it"
      >
        {dropAt === place && dragging !== null && <span aria-hidden="true" className="absolute -left-2.5 top-2 bottom-2 w-1 rounded-full bg-indigo-500" />}
        {dropAt === place + 1 && place === order.length - 1 && dragging !== null && <span aria-hidden="true" className="absolute -right-2.5 top-2 bottom-2 w-1 rounded-full bg-indigo-500" />}
        {body}
        <button
          aria-label={`Take ${column.label} out of the order`}
          className="absolute bottom-10 right-2 z-10 hidden size-6 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-400 shadow-sm transition hover:border-rose-300 hover:text-rose-600 group-hover/tpl:flex group-focus-within/tpl:flex disabled:opacity-30"
          disabled={busy !== null || order.length === 1}
          onClick={() => takeOut(template)}
          type="button"
        >
          <X aria-hidden="true" className="size-3.5" />
        </button>
      </li>
    );
  };

  return (
    <section className="mt-6 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-linear-to-r from-indigo-50/70 via-white to-violet-50/50 px-5 py-4">
        <div className="flex items-center gap-3">
          <span className="flex size-9 items-center justify-center rounded-xl bg-linear-to-br from-indigo-600 to-violet-500 text-white shadow-sm shadow-indigo-500/30">
            <FileText aria-hidden="true" className="size-4" />
          </span>
          <h2 className="text-sm font-semibold text-slate-900">PDF templates</h2>
        </div>
        {selected && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <button
                aria-expanded={copyOpen}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 transition hover:border-indigo-300 hover:text-indigo-700 disabled:opacity-40"
                disabled={busy !== null || others.length === 0}
                onClick={() => { setCopyOpen((open) => !open); setCopyTo([]); }}
                type="button"
              >
                {busy === "copy" ? <LoadingIcon className="size-3.5" /> : <Copy aria-hidden="true" className="size-3.5" />}
                Copy {selected.name}&apos;s order to…
              </button>
              {copyOpen && (
                <div className="absolute right-0 top-full z-30 mt-1.5 w-64 rounded-xl border border-slate-200 bg-white p-2 shadow-lg">
                  <label className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50">
                    <input
                      checked={copyTo.length === others.length}
                      onChange={(event) => setCopyTo(event.target.checked ? others.map((row) => row.managerId) : [])}
                      type="checkbox"
                    />
                    All other Managers ({others.length})
                  </label>
                  <div className="my-1 max-h-56 overflow-y-auto border-t border-slate-100 pt-1">
                    {others.map((row) => (
                      <label className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-slate-700 hover:bg-slate-50" key={row.managerId}>
                        <input
                          checked={copyTo.includes(row.managerId)}
                          onChange={(event) => setCopyTo((list) => event.target.checked ? [...list, row.managerId] : list.filter((id) => id !== row.managerId))}
                          type="checkbox"
                        />
                        <span className="flex-1 truncate">{row.name}</span>
                        <span className="tabular-nums text-slate-400">{orders[row.managerId]?.length ?? 0}/{columns.length}</span>
                      </label>
                    ))}
                  </div>
                  <div className="flex justify-end gap-1.5 border-t border-slate-100 pt-2">
                    <button className="rounded-lg px-2.5 py-1.5 text-xs text-slate-500 hover:text-slate-800" onClick={() => setCopyOpen(false)} type="button">Cancel</button>
                    <button
                      className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-700 disabled:opacity-40"
                      disabled={copyTo.length === 0}
                      onClick={copyOrder}
                      type="button"
                    >
                      Copy to {copyTo.length}
                    </button>
                  </div>
                </div>
              )}
            </div>
            <button
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 transition hover:border-indigo-300 hover:text-indigo-700 disabled:opacity-40"
              disabled={busy !== null || isNumberOrder}
              onClick={() => saveOrder(allInNumberOrder, "all")}
              title="Every template, in template-number order"
              type="button"
            >
              {busy === "all" ? <LoadingIcon className="size-3.5" /> : <RotateCcw aria-hidden="true" className="size-3.5" />}
              All, 1 → {columns.length}
            </button>
          </div>
        )}
      </header>

      {rows.length === 0 ? (
        <p className="px-5 py-6 text-center text-xs text-slate-500">No active Managers</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2 border-b border-slate-100 px-5 py-3">
            {rows.map((row) => {
              const active = row.managerId === selectedId;
              const count = orders[row.managerId]?.length ?? 0;
              return (
                <button
                  aria-pressed={active}
                  className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-medium transition ${active
                    ? "border-transparent bg-linear-to-r from-indigo-600 to-violet-500 text-white shadow-sm shadow-indigo-500/30"
                    : "border-slate-200 text-slate-600 hover:border-indigo-300 hover:text-indigo-700"}`}
                  key={row.managerId}
                  onClick={() => { setSelectedId(row.managerId); setError(null); setNotice(null); setCopyOpen(false); }}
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
            <div className="space-y-5 px-5 py-5">
              <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1.5 text-xs text-slate-500">
                <span>
                  <b className="font-semibold text-slate-800">In rotation ({order.length})</b>: used in this order, then from the first again.
                  {" "}Drag to change the order; the number under a page is its résumés in the last 30 days.
                </span>
                {nextUp.length > 0 && (
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    <Play aria-hidden="true" className="size-3 fill-emerald-500 text-emerald-500" />
                    <span className="font-semibold text-slate-800">Next résumé:</span>
                    {nextUp.map((entry) => (
                      <span className="rounded-full bg-emerald-50 px-2 py-0.5 font-medium text-emerald-700 ring-1 ring-emerald-200" key={`${entry.name}-${entry.template}`}>
                        {entry.name ? `${entry.name} → ` : ""}Template {byId.get(entry.template)?.number}
                      </span>
                    ))}
                  </span>
                )}
              </div>
              {(error || notice) && (
                <p className={`text-xs font-medium ${error ? "text-rose-600" : "text-emerald-600"}`} role={error ? "alert" : "status"}>{error ?? notice}</p>
              )}

              <ol
                aria-label={`Template order for ${selected.name}`}
                className={`grid min-h-40 grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-4 rounded-2xl p-1 transition ${dragging && !order.includes(dragging) ? "bg-indigo-50/60 ring-2 ring-indigo-300" : ""}`}
                onDragOver={(event) => { if (dragging) { event.preventDefault(); if (dropAt === null || dropAt === "off") setDropAt(order.length); } }}
                onDrop={(event) => { event.stopPropagation(); dropInRotation(event); }}
              >
                {order.map((template, index) => card(template, index))}
              </ol>

              <div>
                <p className="mb-2 text-xs text-slate-500">
                  <b className="font-semibold text-slate-800">Not used ({unused.length})</b>: click one, or drag it up, to add it; drag a card down here to stop using it.
                </p>
                <div
                  className={`grid min-h-28 grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-4 rounded-2xl border-2 border-dashed p-3 transition ${dragging && order.includes(dragging)
                    ? dropAt === "off" ? "border-rose-300 bg-rose-50/50" : "border-slate-300"
                    : "border-slate-100"}`}
                  onDragLeave={() => { if (dropAt === "off") setDropAt(null); }}
                  onDragOver={(event) => { if (dragging) { event.preventDefault(); setDropAt("off"); } }}
                  onDrop={dropInUnused}
                >
                  {unused.length === 0
                    ? <p className="col-span-full self-center text-center text-xs text-slate-400">Every template is in the rotation.</p>
                    : unused.map((column) => card(column.id, null))}
                </div>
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
const THUMB_WIDTH = 220;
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
      className={`theme-light pointer-events-none relative block overflow-hidden rounded-[3px] bg-white shadow-md ring-1 ring-slate-900/10 transition ${faded ? "opacity-35" : ""} ${drawn ? "" : "animate-pulse"}`}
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
