import "server-only";

import { eq } from "drizzle-orm";
import { users } from "@/db/schema";
import { db } from "@/lib/db";
import { openSecret, sealSecret } from "@/server/apply/site-account-password";

// A staff member's sign-in password kept readable (users.login_password_sealed) next to its one-way
// hash, so it can be shown: to the person on My profile and to the Super Admin under Change
// credentials, never to an Admin for someone else. Sign-in checks the hash only. A changed AUTH_SECRET
// makes the sealed copies unreadable; each comes back at that person's next sign-in.

const PURPOSE = "qts-login-password";

export const sealLoginPassword = (password: string): string => sealSecret(PURPOSE, password);

/** The password, or null when none is kept yet or it cannot be read. */
export const openLoginPassword = (stored: string | null | undefined): string | null => openSecret(PURPOSE, stored);

/**
 * After a sign-in whose password was checked: keep the readable copy when it is missing or differs
 * (passwords set before 2026-12-06, or after an AUTH_SECRET change). One write the first time only;
 * a failure never stops the sign-in.
 */
export async function rememberLoginPassword(userId: string, password: string, stored: string | null): Promise<void> {
  if (openLoginPassword(stored) === password) return;
  try {
    await db.update(users).set({ loginPasswordSealed: sealLoginPassword(password) }).where(eq(users.id, userId));
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : error instanceof Error ? error.name : "unknown";
    console.error("[auth] keeping the readable sign-in password failed", { code });
  }
}
