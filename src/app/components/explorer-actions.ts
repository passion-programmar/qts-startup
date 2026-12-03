"use server";

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { headers } from "next/headers";
import { readResumeRootAction } from "@/app/components/resume-root-actions";

// (2026-12-02, the Manager: "Folder" opens Windows Explorer.) Only a QTS server running on the Manager's own
// Windows PC (a local copy, opened at localhost) can start Explorer there; the live server (Vercel) cannot
// reach anyone's PC, so the page asks the QTS extension instead. Only a folder inside the user's saved
// QTS_Resume opens; nothing else is ever started.
export async function openFolderInExplorerAction(folder: string): Promise<{ ok: boolean; error?: string }> {
  const host = ((await headers()).get("host") || "").replace(/:\d+$/, "");
  if (process.platform !== "win32" || !["localhost", "127.0.0.1", "[::1]"].includes(host)) {
    return { ok: false, error: "local-only" };
  }
  const root = await readResumeRootAction();
  if (!root) return { ok: false, error: "QTS_Resume is not known yet." };
  const rest = String(folder || "").replace(/\\/g, "/").replace(/^QTS_Resume\/?/i, "").split("/").filter(Boolean);
  const target = path.resolve(root, ...rest);
  if (!target.toLowerCase().startsWith(path.resolve(root).toLowerCase())) return { ok: false, error: "That folder is outside QTS_Resume." };
  if (!existsSync(target)) return { ok: false, error: "This résumé is not in QTS_Resume on this computer." };
  const child = spawn("explorer.exe", [target], { detached: true, stdio: "ignore" });
  child.unref();
  return { ok: true };
}
