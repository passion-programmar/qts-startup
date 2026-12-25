"use client";

import { Copy, Eye, FolderOpen } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { readResumeRootAction, saveResumeRootAction } from "@/app/components/resume-root-actions";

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
 * (2026-12-25, the Manager: Jobs page) A label (the row's "Résumé ready" status) that opens the résumé PDF
 * in a new tab when clicked, as the Bids page's Open résumé does (the QTS extension on the live site, else
 * the page reads QTS_Resume itself). Its full path is the tooltip; a problem shows under it.
 */
export function OpenResumeLabel({ folder, children }: { folder: string; children: ReactNode }) {
  const root = useResumeRoot();
  const files = useResumeFiles(folder);
  const paths = fullResumePaths(root ?? "Downloads\\QTS_Resume", folder);
  return (
    <>
      <button
        aria-label="Open résumé in a new tab"
        className="block cursor-pointer text-left transition-opacity hover:opacity-80 disabled:cursor-wait disabled:opacity-60"
        disabled={files.pending}
        onClick={files.openResume}
        title={`Open résumé: ${paths.filePath || paths.folderPath}`}
        type="button"
      >
        {children}
      </button>
      {files.message && <span className="mt-1 block max-w-56 text-[11px] text-amber-700" role="status">{files.message}</span>}
    </>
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

// (2026-12-25, the Manager) Résumé PDFs and folders open only through the QTS extension, from the Apply PDFs
// folder set once in it (Tools), on every page: the live site and a local copy alike. The page never asks
// for a folder itself any more, and the local QTS server no longer opens Windows Explorer.
const needsExtension = "Opening résumés needs the QTS extension in this Chrome: set its Apply PDFs folder once (Tools), then reload this page.";
function useResumeFiles(folder: string) {
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  async function ask(type: "open-resume-pdf" | "open-resume-folder") {
    setPending(true);
    setMessage(null);
    const answer = await askExtension(folder, type);
    setPending(false);
    if (answer.ok) return;
    if (answer.noAnswer) setMessage(extensionSeen ? reloadPage : needsExtension);
    else if (answer.notHere) setMessage("This résumé is not on this computer.");
    else setMessage(answer.error ?? (type === "open-resume-pdf" ? "The résumé could not be opened." : "The folder could not be opened."));
  }
  return { message, setMessage, pending, openResume: () => ask("open-resume-pdf"), toggleFolder: () => ask("open-resume-folder") };
}

// The Bids page's folder link: the QTS extension opens the job folder in Windows Explorer; the path is its tooltip.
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
