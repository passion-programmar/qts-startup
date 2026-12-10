"use client";

// Résumés read by the page itself, without the QTS extension (2026-12-02, the Manager: each Manager works on
// their own computer). Chrome's File System Access: the Manager chooses Downloads\QTS_Resume once in this
// browser; the folder is remembered here (IndexedDB) and Chrome may keep the permission ("Allow on every
// visit"). Works on the live site and on a local copy alike. Windows Explorer itself can never be opened by
// a web page, so a folder is listed in the page instead.

type DirectoryHandle = FileSystemDirectoryHandle & {
  queryPermission?: (options: { mode: "read" }) => Promise<PermissionState>;
  requestPermission?: (options: { mode: "read" }) => Promise<PermissionState>;
  values?: () => AsyncIterable<FileSystemHandle>;
};
type PickerWindow = Window & { showDirectoryPicker?: (options?: { id?: string; mode?: "read"; startIn?: string }) => Promise<DirectoryHandle> };

export type ResumeFileResult = { ok: true } | { ok: false; error: string };
export type FolderEntry = { name: string; open: () => Promise<ResumeFileResult> };

const DB_NAME = "qts-resume-files";
const STORE = "handles";
const KEY = "QTS_Resume";

export function canReadResumeFiles(): boolean {
  return typeof window !== "undefined" && typeof (window as PickerWindow).showDirectoryPicker === "function";
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function savedHandle(): Promise<DirectoryHandle | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const request = db.transaction(STORE, "readonly").objectStore(STORE).get(KEY);
      request.onsuccess = () => resolve((request.result as DirectoryHandle | undefined) ?? null);
      request.onerror = () => resolve(null);
    });
  } catch { return null; }
}
async function saveHandle(handle: DirectoryHandle): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const request = db.transaction(STORE, "readwrite").objectStore(STORE).put(handle, KEY);
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
    });
  } catch { /* not kept: chosen again next time */ }
}

/** QTS_Resume with read permission: the remembered folder, else chosen now (needs the Manager's click). */
async function resumeRoot(): Promise<DirectoryHandle | string> {
  if (!canReadResumeFiles()) return "This browser cannot read files from a page. Use Chrome or Edge.";
  let handle = await savedHandle();
  if (handle) {
    const state = (await handle.queryPermission?.({ mode: "read" })) ?? "prompt";
    if (state === "granted") return handle;
    if ((await handle.requestPermission?.({ mode: "read" }).catch(() => "denied" as PermissionState)) === "granted") return handle;
  }
  try {
    handle = await (window as PickerWindow).showDirectoryPicker!({ id: "qts-resume", mode: "read", startIn: "downloads" });
  } catch {
    return "Choose the QTS_Resume folder (Downloads › QTS_Resume) to open résumés from this page.";
  }
  if (handle.name !== "QTS_Resume") return `That folder is "${handle.name}". Choose Downloads › QTS_Resume.`;
  await saveHandle(handle);
  return handle;
}

/** The remembered QTS_Resume when it can be read now without asking (no click needed), else null. */
async function readyRoot(): Promise<DirectoryHandle | null> {
  const handle = await savedHandle();
  return handle && (await handle.queryPermission?.({ mode: "read" })) === "granted" ? handle : null;
}

/** The job's folder inside QTS_Resume ("QTS_Resume/MSK/Andrei Sava/2026-…/"), or why it is not there. */
async function jobFolder(root: DirectoryHandle, folder: string): Promise<DirectoryHandle | string> {
  const parts = folder.replace(/\\/g, "/").split("/").map((part) => part.trim()).filter(Boolean);
  if (parts[0]?.toLowerCase() === "qts_resume") parts.shift();
  let current: DirectoryHandle = root;
  for (const part of parts) {
    try {
      current = await current.getDirectoryHandle(part) as DirectoryHandle;
    } catch {
      return "This résumé is not in QTS_Resume on this computer.";
    }
  }
  return current;
}

async function pdfFiles(dir: DirectoryHandle): Promise<FileSystemFileHandle[]> {
  const files: FileSystemFileHandle[] = [];
  for await (const entry of dir.values?.() ?? []) {
    if (entry.kind === "file" && /\.pdf$/i.test(entry.name)) files.push(entry as FileSystemFileHandle);
  }
  return files.sort((a, b) => a.name.localeCompare(b.name));
}

/** Opens a file in the tab opened at the click (a tab opened later would be blocked as a pop-up). */
async function showInTab(file: FileSystemFileHandle, tab: Window | null): Promise<ResumeFileResult> {
  const blob = await file.getFile();
  const url = URL.createObjectURL(new Blob([blob], { type: "application/pdf" }));
  if (tab && !tab.closed) tab.location.href = url;
  // (2026-12-11) Chrome blocks a tab opened too long after the click: say so instead of nothing.
  else if (!window.open(url, "_blank")) {
    URL.revokeObjectURL(url);
    return { ok: false, error: "Chrome blocked the new tab. Click again." };
  }
  setTimeout(() => URL.revokeObjectURL(url), 10 * 60 * 1000);
  return { ok: true };
}

// A click can either let Chrome ask for the folder or open a tab, not both: when the folder still needs
// choosing or allowing, this click does that and asks for one more click.
async function rootForClick(): Promise<DirectoryHandle | string> {
  const ready = await readyRoot();
  if (ready) return ready;
  const asked = await resumeRoot();
  return typeof asked === "string" ? asked : "QTS_Resume is allowed now. Click again to open.";
}

/** The job's résumé PDF (not its cover letter) in a new tab. Call from a click. */
export async function openResumeFile(folder: string): Promise<ResumeFileResult> {
  const root = await rootForClick();
  if (typeof root === "string") return { ok: false, error: root };
  const tab = window.open("about:blank", "_blank");
  const dir = await jobFolder(root, folder);
  if (typeof dir === "string") { tab?.close(); return { ok: false, error: dir }; }
  const files = await pdfFiles(dir);
  const candidate = folder.replace(/\\/g, "/").split("/").filter(Boolean)[2] ?? "";
  const resume = files.find((file) => file.name.toLowerCase() === `${candidate.toLowerCase()}.pdf`)
    ?? files.find((file) => !/cover[_\s-]?letter/i.test(file.name)) ?? null;
  if (!resume) { tab?.close(); return { ok: false, error: "No résumé PDF in this job's folder." }; }
  return showInTab(resume, tab);
}

/** The job folder's PDFs, each one opening in a new tab. Call from a click. */
export async function listResumeFolder(folder: string): Promise<FolderEntry[] | string> {
  const ready = await readyRoot();
  const root = ready ?? await resumeRoot();
  if (typeof root === "string") return root;
  const dir = await jobFolder(root, folder);
  if (typeof dir === "string") return dir;
  const files = await pdfFiles(dir);
  if (!files.length) return "This job's folder has no PDF.";
  return files.map((file) => ({ name: file.name, open: () => showInTab(file, window.open("about:blank", "_blank")) }));
}
