import "server-only";

import { and, eq, isNull } from "drizzle-orm";
import { users } from "@/db/schema";
import { db } from "@/lib/db";

/**
 * (2026-12-24) Whether this Manager may see and change Djinni on the People page: the Super Admin turns
 * it on per Manager (Settings › Managers › Djinni). Anyone who is not an active Manager gets false.
 */
export async function managerCanUseDjinni(managerId: string): Promise<boolean> {
  const [row] = await db
    .select({ on: users.canUseDjinni })
    .from(users)
    .where(and(eq(users.id, managerId), eq(users.role, "manager"), isNull(users.blockedAt)))
    .limit(1);
  return row?.on === true;
}
