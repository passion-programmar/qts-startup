"use server";

import { eq } from "drizzle-orm";
import { settings } from "@/db/schema";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";

// The full Windows path of the user's QTS_Resume folder ("C:\Users\a\Downloads\QTS_Resume"), kept on the
// server (2026-12-02, the Manager: one computer): learned from the QTS extension whenever it answers, and
// used by every page's résumé paths when it does not (localhost, a Chrome without the extension).
const keyOf = (userId: string) => `resumeRoot:${userId}`;
// A local Windows folder named QTS_Resume: "C:\…\QTS_Resume", never a network path or a URL.
const ROOT = /^[A-Za-z]:\\(?:[^\\/:*?"<>|\r\n]+\\)*QTS_Resume$/;

export async function readResumeRootAction(): Promise<string | null> {
  const user = await getCurrentUser();
  if (!user) return null;
  const [row] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, keyOf(user.id))).limit(1);
  return typeof row?.value === "string" && ROOT.test(row.value) ? row.value : null;
}

export async function saveResumeRootAction(root: string): Promise<boolean> {
  const user = await getCurrentUser();
  const value = typeof root === "string" ? root.trim().replace(/[\\/]+$/, "").replace(/\//g, "\\") : "";
  if (!user || value.length > 400 || !ROOT.test(value)) return false;
  await db.insert(settings).values({ key: keyOf(user.id), value, updatedByUserId: user.id })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedByUserId: user.id, updatedAt: new Date() } });
  return true;
}
