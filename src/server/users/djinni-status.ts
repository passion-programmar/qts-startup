// The candidate's djinni.co account as their Manager marks it (2026-12-06), beside LinkedIn's on People.
// Only "live" candidates get djinni jobs: Get JD saves djinni.co jobs for them alone, and Generation, the
// Easy Apply page and the pinned panel leave other candidates' djinni jobs waiting (djinniJobAllowed).
// New and existing candidates start at "none" until the Manager marks them.

export const DJINNI_STATUSES = ["none", "live", "blocked"] as const;
export type DjinniStatus = (typeof DJINNI_STATUSES)[number];

export const DJINNI_STATUS_LABELS: Record<DjinniStatus, string> = {
  none: "None",
  live: "Live",
  blocked: "Blocked",
};

export function isDjinniStatus(value: unknown): value is DjinniStatus {
  return typeof value === "string" && (DJINNI_STATUSES as readonly string[]).includes(value);
}

/** An unknown value reads as "none", the default. */
export function djinniStatusOf(value: unknown): DjinniStatus {
  return isDjinniStatus(value) ? value : "none";
}
