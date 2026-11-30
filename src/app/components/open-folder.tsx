"use client";

import { Copy, Eye, FolderOpen } from "lucide-react";
import { useState } from "react";

// A résumé folder that opens in Windows Explorer from any Chrome on this PC: the QTS extension shows
// the résumé it downloaded there, or (saved by another Chrome) reads it through its Apply PDFs folder
// access and shows it. A folder not on this PC, or no access, says so and offers to copy the path.
// With a label, the button shows only that and the path is its tooltip.
export function OpenFolderButton({ folder, savedOn, label }: { folder: string; savedOn: string | null; label?: string }) {
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const display = `Downloads\\${folder.replace(/\//g, "\\").replace(/\\+$/, "")}`;

  async function open() {
    setPending(true);
    setMessage(null);
    const result = await askExtension(folder);
    setPending(false);
    if (result.ok) return;
    setMessage(result.notHere
      ? `Not on this PC${savedOn ? ` (saved on ${savedOn})` : ""}; open it there, or copy the path.`
      : result.error || "Open this page in a Chrome with the QTS extension.");
  }

  async function copy() {
    await navigator.clipboard.writeText(display).catch(() => {});
    setMessage("Path copied.");
  }

  return (
    <div className="min-w-0 text-xs">
      <button
        className="inline-flex max-w-full items-start gap-1 text-left text-blue-700 hover:underline disabled:opacity-60"
        disabled={pending}
        onClick={open}
        title={label ? `Open ${display} in Windows Explorer` : "Open in Windows Explorer"}
        type="button"
      >
        <FolderOpen aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
        <span className="break-all">{label ?? display}</span>
      </button>
      {savedOn && !label && <span className="mt-0.5 block text-[10px] text-slate-500">Saved on {savedOn}</span>}
      {message && (
        <span className="mt-1 flex items-start gap-1 text-[10px] text-amber-700" role="status">
          {message}
          <button aria-label="Copy folder path" className="shrink-0 text-slate-500 hover:text-slate-800" onClick={copy} type="button">
            <Copy className="size-3" />
          </button>
        </span>
      )}
    </div>
  );
}

/**
 * The résumé PDF of a folder, opened in a new Chrome tab by the QTS extension (2026-11-30): read from
 * QTS_Resume on this PC whichever Chrome saved it, shown by Chrome's own PDF viewer.
 */
export function OpenResumeButton({ folder, savedOn }: { folder: string; savedOn: string | null }) {
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function open() {
    setPending(true);
    setMessage(null);
    const result = await askExtension(folder, "open-resume-pdf");
    setPending(false);
    if (result.ok) return;
    setMessage(result.notHere
      ? `Not on this PC${savedOn ? ` (saved on ${savedOn})` : ""}.`
      : result.error || "Open this page in a Chrome with the QTS extension.");
  }

  return (
    <span className="inline-flex flex-col text-xs">
      <button
        aria-label="Open the résumé PDF in Chrome"
        className="inline-flex size-6 items-center justify-center rounded-md text-blue-700 hover:bg-blue-50 disabled:opacity-60"
        disabled={pending}
        onClick={open}
        title="Open the résumé PDF in Chrome"
        type="button"
      >
        <Eye aria-hidden="true" className="size-3.5" />
      </button>
      {message && <span className="mt-1 block max-w-40 text-[10px] text-amber-700" role="status">{message}</span>}
    </span>
  );
}

type ExtensionAnswer = { ok: boolean; notHere?: boolean; error?: string };

/** Asks the QTS extension (through its bridge on this site) to open a folder or its résumé; times out without one. */
function askExtension(folder: string, type: "open-resume-folder" | "open-resume-pdf" = "open-resume-folder"): Promise<ExtensionAnswer> {
  return new Promise((resolve) => {
    const requestId = crypto.randomUUID();
    const done = (answer: ExtensionAnswer) => {
      window.removeEventListener("message", listen);
      clearTimeout(timer);
      resolve(answer);
    };
    const listen = (event: MessageEvent) => {
      if (event.source !== window || event.data?.source !== "qts-extension" || event.data.requestId !== requestId) return;
      done({ ok: event.data.ok === true, notHere: event.data.notHere === true, error: event.data.error });
    };
    const timer = setTimeout(() => done({ ok: false, error: "The QTS extension did not answer. Open this page in a Chrome with the extension." }), 4000);
    window.addEventListener("message", listen);
    window.postMessage({ source: "qts-app", type, requestId, folder }, window.location.origin);
  });
}
