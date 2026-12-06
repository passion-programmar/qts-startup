// The LinkedIn profile checklist (2026-12-05; 10+ connections added 2026-12-06): LinkedIn's own "All-Star" items, which the Manager
// ticks on the Edit candidate page. Optional: nothing ticked = not filled in (no bar on People).
// Stored in profiles.linkedin_profile_checks as the ticked keys.

export const LINKEDIN_PROFILE_ITEMS = [
  { key: "photo", label: "Photo" },
  { key: "headline", label: "Headline" },
  { key: "about", label: "About (summary)" },
  { key: "experience", label: "Experience (current + 2 past)" },
  { key: "education", label: "Education" },
  // "5+ skills" and "Location & industry" removed (2026-12-05, the Manager); old ticks of them are ignored.
  // (2026-12-06, the Manager) 10+ connections added before 50+, so the bar has a step on the way there.
  { key: "connections_10", label: "10+ connections" },
  { key: "connections", label: "50+ connections" },
] as const;

export type LinkedInProfileItem = (typeof LINKEDIN_PROFILE_ITEMS)[number]["key"];

const ITEM_KEYS = new Set<string>(LINKEDIN_PROFILE_ITEMS.map((item) => item.key));

/**
 * Only known keys, each once, in the list's order; an empty list is "not filled in" (null). 50+
 * connections always counts 10+ too (candidates ticked at 50+ before 10+ existed keep a full bar).
 */
export function cleanLinkedInProfileChecks(values: readonly unknown[] | null | undefined): LinkedInProfileItem[] | null {
  if (!values) return null;
  const picked = new Set(values.filter((value): value is string => typeof value === "string" && ITEM_KEYS.has(value)));
  if (picked.has("connections")) picked.add("connections_10");
  const ordered = LINKEDIN_PROFILE_ITEMS.map((item) => item.key).filter((key) => picked.has(key));
  return ordered.length ? ordered : null;
}

/**
 * Each step of the segmented bar has its own colour (2026-12-05), from red (first) through orange,
 * amber and lime to green (last), so a fuller bar reads greener.
 */
export function linkedInProfileStepColor(index: number, total: number): string {
  const hue = total > 1 ? Math.round((index / (total - 1)) * 140) : 140;
  return `hsl(${hue} 78% 48%)`;
}

/** The share ticked and the items still missing, or null when not filled in. */
export function linkedInProfileCompletion(values: readonly unknown[] | null | undefined): { percent: number; done: number; total: number; missing: string[] } | null {
  const checks = cleanLinkedInProfileChecks(values);
  if (!checks) return null;
  const total = LINKEDIN_PROFILE_ITEMS.length;
  return {
    done: checks.length,
    total,
    percent: Math.round((checks.length / total) * 100),
    missing: LINKEDIN_PROFILE_ITEMS.filter((item) => !checks.includes(item.key)).map((item) => item.label),
  };
}
