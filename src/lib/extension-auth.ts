import "server-only";

import { SignJWT, jwtVerify } from "jose";
import { and, eq, isNull } from "drizzle-orm";
import { users } from "@/db/schema";
import { db } from "@/lib/db";

// (2026-12-03, the Manager) 7 days, the same as the website's sign-in (was 24 hours). A password change,
// a Super Admin edit or a block still ends it: the check below reads auth_version and blocked_at, at
// most a minute old (the sign-in cache, 2026-12-20).
const extensionTokenLifetimeSeconds = 60 * 60 * 24 * 7;
const extensionTokenIssuer = "qts-job-system";
const extensionTokenAudience = "qts-browser-extension";

export type ExtensionManager = {
  id: string;
  role: "manager";
  displayName: string;
  loginName: string;
  authVersion: number;
};

function getAuthSecret(): Uint8Array {
  const secret = process.env.AUTH_SECRET;
  if (!secret || Buffer.byteLength(secret, "utf8") < 32) {
    throw new Error("AUTH_SECRET must contain at least 32 bytes.");
  }
  return new TextEncoder().encode(secret);
}

export async function createExtensionToken(
  manager: ExtensionManager,
): Promise<{ token: string; expiresAt: number }> {
  const now = Math.floor(Date.now() / 1000);
  const expiresAtSeconds = now + extensionTokenLifetimeSeconds;
  const token = await new SignJWT({
    role: manager.role,
    authVersion: manager.authVersion,
    tokenType: "extension_access",
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(extensionTokenIssuer)
    .setAudience(extensionTokenAudience)
    .setSubject(manager.id)
    .setIssuedAt(now)
    .setExpirationTime(expiresAtSeconds)
    .sign(getAuthSecret());

  return { token, expiresAt: expiresAtSeconds * 1000 };
}

export async function getExtensionManager(
  request: Request,
): Promise<ExtensionManager | null> {
  return (await getExtensionManagerWithApplyAccess(request))?.manager ?? null;
}

/** The Manager's Apply settings, read with the session check so the Apply routes need no second read. */
export type ExtensionApplySettings = {
  applyReviewMode: string | null;
  autoSubmit: boolean;
  autoApplyApi: boolean;
  applyParallelLimit: number;
};

type ExtensionSignIn = { manager: ExtensionManager; canUseApply: boolean; applySettings: ExtensionApplySettings };

// ---- The sign-in cache (2026-12-20, the Manager: fewer database calls) ----
// Every extension call checked the Manager's row in the database. This server instance now remembers
// a successful check for a minute, per Manager and login version: a new password (a new version)
// misses it and is checked at once; a block, a password change or an Apply setting change made through
// this instance forgets it at once (forgetExtensionSignIn); one made elsewhere counts within a minute.
// A failed check is never remembered. Only in production (tests and development read every time).
const SIGN_IN_CACHE_MS = 60 * 1000;
const SIGN_IN_CACHE_MAX = 1000;
const signInCache = new Map<string, { authVersion: number; at: number; value: ExtensionSignIn }>();
const signInCacheOn = () => process.env.NODE_ENV === "production";

/** Forgets the remembered sign-in check of these Managers (after changing their row). */
export function forgetExtensionSignIn(...managerIds: string[]): void {
  for (const id of managerIds) signInCache.delete(id);
}

function rememberedSignIn(managerId: string, authVersion: number): ExtensionSignIn | null {
  if (!signInCacheOn()) return null;
  const entry = signInCache.get(managerId);
  if (!entry || entry.authVersion !== authVersion || Date.now() - entry.at >= SIGN_IN_CACHE_MS) return null;
  return entry.value;
}

function rememberSignIn(managerId: string, authVersion: number, value: ExtensionSignIn): void {
  if (!signInCacheOn()) return;
  signInCache.delete(managerId);
  signInCache.set(managerId, { authVersion, at: Date.now(), value });
  // (The oldest first: a Map keeps insertion order.)
  while (signInCache.size > SIGN_IN_CACHE_MAX) signInCache.delete(signInCache.keys().next().value as string);
}

/** The signed-in Manager and whether Super Admin turned Apply on, from the same database read. */
export async function getExtensionManagerWithApplyAccess(
  request: Request,
): Promise<ExtensionSignIn | null> {
  const authorization = request.headers.get("authorization");
  const match = authorization?.match(/^Bearer\s+(\S+)$/i);
  if (!match) return null;

  let managerId: string;
  let authVersion: number;
  try {
    const { payload } = await jwtVerify(match[1], getAuthSecret(), {
      algorithms: ["HS256"],
      issuer: extensionTokenIssuer,
      audience: extensionTokenAudience,
    });
    if (
      typeof payload.sub !== "string" ||
      payload.role !== "manager" ||
      payload.tokenType !== "extension_access" ||
      typeof payload.authVersion !== "number"
    ) {
      return null;
    }
    managerId = payload.sub;
    authVersion = payload.authVersion;
  } catch {
    return null;
  }

  const remembered = rememberedSignIn(managerId, authVersion);
  if (remembered) return remembered;

  const [manager] = await db
    .select({
      id: users.id,
      role: users.role,
      displayName: users.displayName,
      loginName: users.loginName,
      authVersion: users.authVersion,
      canUseApply: users.canUseApply,
      applyReviewMode: users.applyReviewMode,
      autoSubmit: users.autoSubmit,
      autoApplyApi: users.autoApplyApi,
      applyParallelLimit: users.autoApplyParallelLimit,
    })
    .from(users)
    .where(
      and(
        eq(users.id, managerId),
        eq(users.role, "manager"),
        eq(users.authVersion, authVersion),
        isNull(users.blockedAt),
      ),
    )
    .limit(1);

  if (!manager?.displayName || !manager.loginName) return null;
  const signedIn: ExtensionSignIn = {
    manager: {
      id: manager.id,
      role: "manager",
      displayName: manager.displayName,
      loginName: manager.loginName,
      authVersion: manager.authVersion,
    },
    canUseApply: manager.canUseApply,
    applySettings: {
      applyReviewMode: manager.applyReviewMode,
      autoSubmit: manager.autoSubmit === true,
      autoApplyApi: manager.autoApplyApi === true,
      applyParallelLimit: manager.applyParallelLimit,
    },
  };
  rememberSignIn(managerId, authVersion, signedIn);
  return signedIn;
}
