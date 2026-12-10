"use client";

import { Copy, Eye, FileText, FolderOpen } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { readResumeRootAction, saveResumeRootAction } from "@/app/components/resume-root-actions";
import { listResumeFolder, openResumeFile, type FolderEntry } from "@/app/components/resume-files";
import { openFolderInExplorerAction } from "@/app/components/explorer-actions";

/**
 * A résumé folder's full paths on this PC: QTS_Resume's full path (from the QTS extension, else the saved one)
 * plus the folder; the file is named after the candidate's folder. The same rule as the extension
 * (service-worker.js resumeFullPaths). (2026-12-03: the Bids page no longer lists the paths.)
 */
function fullResumePaths(root: string, folder: string) {
  const rest = folder.replace(/\\/g, "/").replace(/^QTS_Resume\/?/i, "").replace(/\/+$/, "");
  const folderPath = `${root.replace(/[\\/]+$/, "")}\\${rest.replace(/\//g, "\\")}`;
  const candidate = rest.split("/")[1] || "";
  return { folderPath, filePath: candidate ? `${folderPath}\\${candidate}.pdf` : "" };
}

/**
 * (2026-12-03, the Manager: Jobs page) A label (the row's "Résumé ready" status) that copies the résumé PDF's
 * full path when clicked, e.g. C:\Users\…\QTS_Resume\MSK\Andrei Sava\<job folder>\Andrei Sava.pdf.
 */
export function CopyResumePath({ folder, children }: { folder: string; children: ReactNode }) {
  const root = useResumeRoot();
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const paths = fullResumePaths(root ?? "Downloads\\QTS_Resume", folder);
  const path = paths.filePath || paths.folderPath;
  async function copy() {
    let done = false;
    try { await navigator.clipboard.writeText(path); done = true; } catch { done = false; }
    setCopied(done ? "yes" : "no");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(null), 1500);
  }
  return (
    <button className="block cursor-copy text-left hover:opacity-80" onClick={copy} title={`Copy ${path}`} type="button">
      {children}
      {copied && (
        <span className={`mt-1 block text-[11px] font-semibold ${copied === "yes" ? "text-emerald-600" : "text-rose-600"}`} role="status">
          {copied === "yes" ? "Path copied" : "Could not copy"}
        </span>
      )}
    </button>
  );
}

// One question per page, shared by every row (2026-12-02: on every page): the extension's answer, saved on
// the server when it is new; without one (localhost, a Chrome without the extension), the saved path.
let rootRequest: Promise<string | null> | null = null;
// (2026-12-11) True once the QTS extension answered this page: a later click with no answer means the
// extension was reloaded or updated since the page opened (its bridge here is gone), so the page asks
// for a reload instead of trying, too late for Chrome, to open the PDF itself (that failed silently).
let extensionSeen = false;
const reloadPage = "The QTS extension was updated. Reload this page (F5), then click again.";
let savedRequest: Promise<string | null> | null = null;
async function resolveRoot(): Promise<string | null> {
  const fromExtension = await askRoot();
  if (fromExtension) {
    let known: string | null = null;
    try { known = window.sessionStorage.getItem("qtsResumeRoot"); } catch { /* storage blocked */ }
    if (known !== fromExtension) {
      saveResumeRootAction(fromExtension).then((saved) => {
        if (saved) try { window.sessionStorage.setItem("qtsResumeRoot", fromExtension); } catch { /* storage blocked */ }
      }).catch(() => {});
    }
    return fromExtension;
  }
  return readResumeRootAction().catch(() => null);
}
function useResumeRoot(): string | null {
  const [root, setRoot] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    // The saved path at once (no 4-second wait for an extension that may not answer), then the extension's.
    savedRequest ??= readResumeRootAction().catch(() => null);
    savedRequest.then((value) => { if (live && value) setRoot((current) => current ?? value); });
    rootRequest ??= resolveRoot();
    rootRequest.then((value) => { if (live && value) setRoot(value); });
    return () => { live = false; };
  }, []);
  return root;
}
function askRoot(): Promise<string | null> {
  return new Promise((resolve) => {
    const requestId = crypto.randomUUID();
    const done = (value: string | null) => {
      window.removeEventListener("message", listen);
      clearTimeout(timer);
      if (!value) rootRequest = null;
      resolve(value);
    };
    const listen = (event: MessageEvent) => {
      if (event.source !== window || event.data?.source !== "qts-extension" || event.data.requestId !== requestId) return;
      extensionSeen = true;
      done(event.data.ok === true && typeof event.data.root === "string" ? event.data.root : null);
    };
    const timer = setTimeout(() => done(null), 4000);
    window.addEventListener("message", listen);
    window.postMessage({ source: "qts-app", type: "resume-root", requestId }, window.location.origin);
  });
}

// (2026-12-02, the Manager: without the extension, on the live site and a local copy alike) A résumé is read by
// the page itself from the QTS_Resume folder the Manager chose once in this browser (resume-files.ts). Windows
// Explorer can never be opened by a web page, so "Folder" lists the job folder's PDFs here instead.
function useResumeFiles(folder: string) {
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [entries, setEntries] = useState<FolderEntry[] | null>(null);
  async function openResume() {
    setPending(true);
    setMessage(null);
    // (2026-12-02, the Manager: never a second folder setup) The QTS extension first: it already has
    // QTS_Resume (Tools › Apply PDFs folder). Only when no extension answers (a local copy, a Chrome without
    // it), the page reads the PDF itself, which asks for the folder once.
    // (Not on a local copy: the extension answers only the live site, and waiting would cost the click's tab.)
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
    const viaExtension = local ? { ok: false } as ExtensionAnswer : await askExtension(folder, "open-resume-pdf");
    if (viaExtension.ok) { setPending(false); return; }
    if (viaExtension.noAnswer && extensionSeen) { setPending(false); setMessage(reloadPage); return; }
    if (viaExtension.notHere || viaExtension.error) {
      setPending(false);
      setMessage(viaExtension.notHere ? "This résumé is not on this computer." : viaExtension.error ?? "The résumé could not be opened.");
      return;
    }
    const result = await openResumeFile(folder).catch(() => ({ ok: false as const, error: "The résumé could not be opened." }));
    setPending(false);
    if (!result.ok) setMessage(result.error);
  }
  async function toggleFolder() {
    if (entries) { setEntries(null); return; }
    setPending(true);
    setMessage(null);
    // Windows Explorer first: the local QTS server on this PC starts it (localhost), else the QTS extension
    // (the live site). Only when neither can, the folder's PDFs are listed here.
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
    const explorer = local
      ? await openFolderInExplorerAction(folder).catch(() => ({ ok: false, error: "" }))
      : await askExtension(folder, "open-resume-folder");
    if (explorer.ok) { setPending(false); return; }
    if (!local && (explorer as ExtensionAnswer).noAnswer && extensionSeen) { setPending(false); setMessage(reloadPage); return; }
    if (explorer.error && explorer.error !== "local-only" && /not in QTS_Resume|outside/.test(explorer.error)) {
      setPending(false);
      setMessage(explorer.error);
      return;
    }
    const listed = await listResumeFolder(folder).catch(() => "The folder could not be read.");
    setPending(false);
    if (typeof listed === "string") setMessage(listed);
    else setEntries(listed);
  }
  async function openEntry(entry: FolderEntry) {
    const result = await entry.open().catch(() => ({ ok: false as const, error: "The file could not be opened." }));
    if (!result.ok) setMessage(result.error);
  }
  return { message, setMessage, pending, entries, openResume, toggleFolder, openEntry };
}

function FolderList({ entries, onOpen }: { entries: FolderEntry[]; onOpen: (entry: FolderEntry) => void }) {
  return (
    <span className="mt-1.5 flex flex-col gap-0.5 rounded-md border border-slate-200 p-1.5">
      {entries.map((entry) => (
        <button className="inline-flex items-center gap-1.5 truncate rounded px-1 py-0.5 text-left text-[11px] text-blue-700 hover:bg-blue-50" key={entry.name} onClick={() => onOpen(entry)} title={`Open ${entry.name}`} type="button">
          <FileText aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="truncate">{entry.name}</span>
        </button>
      ))}
    </span>
  );
}

// The Bids page's folder link: lists the job folder's PDFs (each opens in a new tab); the path is its tooltip.
export function OpenFolderButton({ folder, savedOn, label }: { folder: string; savedOn: string | null; label?: string }) {
  const files = useResumeFiles(folder);
  const display = `Downloads\\${folder.replace(/\//g, "\\").replace(/\\+$/, "")}`;
  async function copy() {
    await navigator.clipboard.writeText(display).catch(() => {});
    files.setMessage("Path copied.");
  }
  return (
    <div className="min-w-0 text-xs">
      <button className="inline-flex max-w-full items-start gap-1 text-left text-blue-700 hover:underline disabled:opacity-60" disabled={files.pending} onClick={files.toggleFolder} title={`Show the files of ${display}`} type="button">
        <FolderOpen aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
        <span className="break-all">{label ?? display}</span>
      </button>
      {savedOn && !label && <span className="mt-0.5 block text-[10px] text-slate-500">Saved on {savedOn}</span>}
      {files.entries && <FolderList entries={files.entries} onOpen={files.openEntry} />}
      {files.message && (
        <span className="mt-1 flex items-start gap-1 text-[10px] text-amber-700" role="status">
          {files.message}
          <button aria-label="Copy folder path" className="shrink-0 text-slate-500 hover:text-slate-800" onClick={copy} type="button">
            <Copy className="size-3" />
          </button>
        </span>
      )}
    </div>
  );
}

/** The Bids page's 👁: the job's résumé PDF in a new tab, read by the page itself. */
/**
 * (2026-12-03, the Manager: Bids, one line per row) A résumé's three actions as a small icon bar:
 * open the PDF, show its folder (Explorer), copy the PDF's full path. Messages and the folder's files show under it.
 */
export function ResumeIconBar({ folder }: { folder: string }) {
  const root = useResumeRoot();
  const files = useResumeFiles(folder);
  const paths = fullResumePaths(root ?? "Downloads\\QTS_Resume", folder);
  const path = paths.filePath || paths.folderPath;
  async function copy() {
    let done = false;
    try { await navigator.clipboard.writeText(path); done = true; } catch { done = false; }
    files.setMessage(done ? "Path copied." : "Could not copy the path.");
    setTimeout(() => files.setMessage((current) => (current === "Path copied." || current === "Could not copy the path." ? null : current)), 1500);
  }
  const button = "inline-flex size-7 items-center justify-center rounded-md text-slate-500 transition hover:bg-indigo-50 hover:text-indigo-600 disabled:opacity-60";
  return (
    <span className="inline-flex flex-col text-xs">
      <span className="inline-flex w-max items-center gap-0.5 rounded-lg border border-slate-200 bg-white p-0.5">
        <button aria-label="Open résumé" className={button} disabled={files.pending} onClick={files.openResume} title="Open résumé" type="button">
          <Eye aria-hidden="true" className="size-4" />
        </button>
        <button aria-label="Show in folder" className={button} disabled={files.pending} onClick={files.toggleFolder} title={`Show in folder: ${paths.folderPath}`} type="button">
          <FolderOpen aria-hidden="true" className="size-4" />
        </button>
        <button aria-label="Copy path" className={button} onClick={copy} title={`Copy path: ${path}`} type="button">
          <Copy aria-hidden="true" className="size-4" />
        </button>
      </span>
      {files.entries && <FolderList entries={files.entries} onOpen={files.openEntry} />}
      {files.message && <span className={`mt-1 block max-w-48 text-[10px] ${files.message === "Path copied." ? "text-emerald-600" : "text-amber-700"}`} role="status">{files.message}</span>}
    </span>
  );
}

/**
 * A résumé's three actions in one row (the Interviews details window): open the PDF, list its folder's PDFs,
 * and copy the folder's full path. Messages show under the row.
 */
export function ResumeActions({ folder }: { folder: string; savedOn: string | null }) {
  const root = useResumeRoot();
  const files = useResumeFiles(folder);
  const fullPath = root ? fullResumePaths(root, folder).folderPath : `Downloads\\${folder.replace(/\//g, "\\").replace(/\\+$/, "")}`;
  async function copy() {
    await navigator.clipboard.writeText(fullPath).catch(() => {});
    files.setMessage("Path copied.");
    setTimeout(() => files.setMessage((current) => (current === "Path copied." ? null : current)), 1500);
  }
  const button = "inline-flex h-7 items-center gap-1.5 rounded-md border border-slate-200 px-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60";
  return (
    <span className="block">
      <span className="flex flex-wrap gap-1.5">
        <button className={button} disabled={files.pending} onClick={files.openResume} title="Open the résumé PDF" type="button"><Eye aria-hidden="true" className="size-3.5" /> Open</button>
        <button className={button} disabled={files.pending} onClick={files.toggleFolder} title={`Show the files of ${fullPath}`} type="button"><FolderOpen aria-hidden="true" className="size-3.5" /> Folder</button>
        <button className={button} onClick={copy} title={`Copy ${fullPath}`} type="button"><Copy aria-hidden="true" className="size-3.5" /> Path</button>
      </span>
      {files.entries && <FolderList entries={files.entries} onOpen={files.openEntry} />}
      {files.message && <span className="mt-1 block text-[11px] text-amber-700" role="status">{files.message}</span>}
    </span>
  );
}

type ExtensionAnswer = { ok: boolean; notHere?: boolean; error?: string; noAnswer?: boolean };

/** Asks the QTS extension (its bridge on the QTS site) to open a folder in Windows Explorer; 3 s at most. */
function askExtension(folder: string, type: "open-resume-folder" | "open-resume-pdf"): Promise<ExtensionAnswer> {
  return new Promise((resolve) => {
    const requestId = crypto.randomUUID();
    const done = (answer: ExtensionAnswer) => {
      window.removeEventListener("message", listen);
      clearTimeout(timer);
      resolve(answer);
    };
    const listen = (event: MessageEvent) => {
      if (event.source !== window || event.data?.source !== "qts-extension" || event.data.requestId !== requestId) return;
      extensionSeen = true;
      done({ ok: event.data.ok === true, notHere: event.data.notHere === true, error: event.data.error });
    };
    const timer = setTimeout(() => done({ ok: false, noAnswer: true }), 3000);
    window.addEventListener("message", listen);
    window.postMessage({ source: "qts-app", type, requestId, folder }, window.location.origin);
  });
}
