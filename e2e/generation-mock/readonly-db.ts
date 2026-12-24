// A stand-in for src/lib/db.ts that can only READ the live database: every statement is checked
// before it is sent, and anything other than a plain SELECT (or WITH ... SELECT) is refused here,
// so a test can read real jobs without any chance of changing them. Used by export-live.mts only.
import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import * as schema from "@/db/schema";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL must be set.");

// Words that change data or settings. Text in quotes is ignored, so a value like 'delete' is fine.
const WRITE = /\b(insert|update|delete|merge|upsert|alter|drop|truncate|create|grant|revoke|copy|vacuum|analyze|call|lock|refresh|reindex|cluster|nextval|setval|set_config|pg_advisory_lock)\b/i;
export const refused: string[] = [];
function check(text: string): void {
  const withoutStrings = text.replace(/'(?:[^']|'')*'/g, "''");
  if (!/^\s*\(?\s*(select|with)\b/i.test(withoutStrings) || WRITE.test(withoutStrings)) {
    refused.push(text.slice(0, 200));
    throw new Error(`READ-ONLY GUARD refused a statement: ${text.slice(0, 200)}`);
  }
}

const real = neon(databaseUrl);
const textOf = (first: unknown): string =>
  Array.isArray(first) && "raw" in (first as object) ? (first as string[]).join("$?") : String(first ?? "");

export const neonSql = new Proxy(real, {
  apply(target, thisArg, args) {
    check(textOf(args[0]));
    return Reflect.apply(target as (...a: unknown[]) => unknown, thisArg, args);
  },
  get(target, property, receiver) {
    if (property === "query") {
      return (text: string, ...rest: unknown[]) => {
        check(text);
        return (target as unknown as { query: (...a: unknown[]) => unknown }).query(text, ...rest);
      };
    }
    if (property === "transaction" || property === "unsafe") {
      return () => { throw new Error(`READ-ONLY GUARD: ${String(property)} is not allowed.`); };
    }
    return Reflect.get(target, property, receiver);
  },
}) as typeof real;

export const db = drizzle({ client: neonSql, schema });
