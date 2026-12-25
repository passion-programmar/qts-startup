import "server-only";

import { and, eq, exists, gt, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import { alias, QueryBuilder, type AnyPgColumn } from "drizzle-orm/pg-core";
import { jobs } from "@/db/schema";

// Generation records nothing on a job until its files are downloaded: then the job is "completed".
// While a Chrome works on a job, the job carries only a short hold (generation_lease_expires_at and
// generation_browser_id), renewed by the Chrome's checks every few seconds, so no other Chrome
// takes it. A closed tab or Chrome, a cancel, or a failure leaves the job as it was, ready to be
// generated again; a hold nobody renews lapses by itself.

/** How long a hold lasts without a renewal. */
export const GENERATION_HOLD_MS = 5 * 60 * 1000;

export const holdUntil = (now: Date = new Date()) => new Date(now.getTime() + GENERATION_HOLD_MS);

/**
 * A Chrome is generating the job now. Always true or false, never NULL: a job without a hold (never
 * held, or released) is not held. (2026-12-25: a bare "hold > now" was NULL for those jobs, so
 * "not held" matched nothing either, and Get JD untick and Give back refused jobs nobody was making.)
 */
export const generationHeld = (now: Date = new Date()) => and(
  isNotNull(jobs.generationLeaseExpiresAt),
  gt(jobs.generationLeaseExpiresAt, now),
  ne(jobs.generationStatus, "completed"),
);

/** No Chrome is generating the job (never held, or the hold lapsed). */
export const generationFree = (now: Date = new Date()) => or(
  isNull(jobs.generationLeaseExpiresAt),
  lte(jobs.generationLeaseExpiresAt, now),
);

type HoldColumns = { generationLeaseExpiresAt: AnyPgColumn; generationStatus: AnyPgColumn };

/**
 * The same as generationHeld, for raw SQL conditions, by the database clock: a job being generated
 * is not deleted or edited. Never NULL, so "not" it is safe. Pass an alias of jobs to test another row.
 */
export const generationHeldSql = (table: HoldColumns = jobs) =>
  sql`(${table.generationLeaseExpiresAt} is not null and ${table.generationLeaseExpiresAt} > now() and ${table.generationStatus} <> 'completed')`;

/** jobs once more, so a statement about a job's other rows can test this row. */
const thisRow = alias(jobs, "this_row");

/**
 * The Manager's job row exists and no Chrome is making its résumé. For a statement in the same batch
 * that changes the job's other rows, so they never change when this row could not. (The query
 * builder writes the alias as "jobs" "this_row"; a bare alias inside sql`` is not a table.)
 */
export const jobRowFree = (jobId: string, managerId: string) =>
  exists(new QueryBuilder().select({ id: thisRow.id }).from(thisRow).where(and(
    eq(thisRow.id, jobId),
    eq(thisRow.managerId, managerId),
    sql`not ${generationHeldSql(thisRow)}`,
  )));
