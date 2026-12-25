// The Overview's time ranges and period labels. No server imports, so the page, the charts and the
// tests share them.

// The Time range menu, in its order. "week": one calendar week, Monday to Sunday, day by day (this
// week first; ?back=N goes N weeks earlier). (2026-12-24) The last 7, 14 or 30 days end today, a day
// each; the last 3 months are its 13 weeks (this one included), a week each; the last 12 months and
// the last 2 years (24 months) a month each, the current one included. "span" names the window in
// "vs the … before". The 2 years keep the key "year" (it was 5 years, a year each).
export const analysisRanges = {
  week: { label: "This week", anchor: "week", bucket: "day", step: "1 day", count: 7, span: "week" },
  d7: { label: "Last 7 days", anchor: "day", bucket: "day", step: "1 day", count: 7, span: "7 days" },
  d14: { label: "Last 14 days", anchor: "day", bucket: "day", step: "1 day", count: 14, span: "14 days" },
  d30: { label: "Last 30 days", anchor: "day", bucket: "day", step: "1 day", count: 30, span: "30 days" },
  m3: { label: "Last 3 months", anchor: "week", bucket: "week", step: "1 week", count: 13, span: "13 weeks" },
  month: { label: "Last 12 months", anchor: "month", bucket: "month", step: "1 month", count: 12, span: "12 months" },
  year: { label: "Last 2 years", anchor: "month", bucket: "month", step: "1 month", count: 24, span: "2 years" },
} as const;
export type AnalysisRange = keyof typeof analysisRanges;
// (2026-12-24) The Overview opens on the last 30 days.
export const defaultAnalysisRange: AnalysisRange = "d30";

// The time zones days, weeks and "today" are counted in. CET unless another is chosen (?tz=).
// CET follows Central European summer time too (CEST), as Berlin does.
export const analysisZones = {
  jp: { label: "Japan", zone: "Asia/Tokyo" },
  cet: { label: "CET", zone: "Europe/Berlin" },
} as const;
export type AnalysisZone = keyof typeof analysisZones;
export const defaultAnalysisZone: AnalysisZone = "cet";

export type AnalysisView = { range: AnalysisRange; weeksBack: number; zone: AnalysisZone };

const maxWeeksBack = 520;

/** Reads ?range=, ?back= and ?tz= from the address; the last 30 days in CET unless asked otherwise. */
export function parseAnalysisView(raw: Record<string, string | string[] | undefined>): AnalysisView {
  const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";
  const rangeValue = first(raw.range);
  const back = Number.parseInt(first(raw.back), 10);
  // An older address with only ?back=N (a past week, before 30 days became the default) still opens that week.
  const range: AnalysisRange = Object.hasOwn(analysisRanges, rangeValue)
    ? (rangeValue as AnalysisRange)
    : !rangeValue && back > 0 ? "week" : defaultAnalysisRange;
  const zoneValue = first(raw.tz);
  const zone: AnalysisZone = Object.hasOwn(analysisZones, zoneValue) ? (zoneValue as AnalysisZone) : defaultAnalysisZone;
  return { range, weeksBack: range === "week" && Number.isFinite(back) && back > 0 ? Math.min(back, maxWeeksBack) : 0, zone };
}

/** How far before the current week, month or year the window starts, as a Postgres interval. */
export function windowStartOffset(view: AnalysisView): string {
  if (view.range === "week") return `${view.weeksBack} weeks`;
  const { bucket, count } = analysisRanges[view.range];
  return `${count - 1} ${bucket}s`;
}

/** The Overview address for a view: the last 30 days in CET is plain "/". */
export function analysisHref(view: AnalysisView): string {
  const params = new URLSearchParams();
  if (view.range !== defaultAnalysisRange) params.set("range", view.range);
  if (view.range === "week" && view.weeksBack > 0) params.set("back", String(view.weeksBack));
  if (view.zone !== defaultAnalysisZone) params.set("tz", view.zone);
  const query = params.toString();
  return query ? `/?${query}` : "/";
}

const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const longMonthNames = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/**
 * A period's start ("2026-11-09") as the axis label ("Mon 9", "Nov 9", "Apr 26", "2026") and the full
 * name the tooltip and table use ("Monday, Nov 9, 2026", "Week of Nov 9, 2026", "April 2026", "2026").
 * A week or the last 7 days name the weekday; 14 or 30 days the month, as they cross months.
 */
export function periodLabels(start: string, range: AnalysisRange): { short: string; full: string } {
  const year = start.slice(0, 4);
  const month = Number(start.slice(5, 7)) - 1;
  if (range === "month" || range === "year") return { short: `${monthNames[month]} ${year.slice(2)}`, full: `${longMonthNames[month]} ${year}` };
  const date = new Date(`${start}T00:00:00Z`);
  const day = `${monthNames[month]} ${date.getUTCDate()}`;
  if (range === "m3") return { short: day, full: `Week of ${day}, ${year}` };
  const dayName = dayNames[date.getUTCDay()];
  const full = `${dayName}, ${day}, ${year}`;
  return { short: range === "week" || range === "d7" ? `${dayName.slice(0, 3)} ${date.getUTCDate()}` : day, full };
}

/** A week from its Monday ("2026-11-09"): "Nov 9 – Nov 15, 2026". */
export function weekSpan(monday: string): string {
  const first = new Date(`${monday}T00:00:00Z`);
  const last = new Date(first.getTime() + 6 * 86_400_000);
  const day = (date: Date) => `${monthNames[date.getUTCMonth()]} ${date.getUTCDate()}`;
  return `${day(first)} – ${day(last)}, ${last.getUTCFullYear()}`;
}

// Bids each Manager aims for per day (a day in the chosen zone), shown as today's progress on the Overview.
// (2026-12-24) 500, up from 300.
export const DAILY_BID_TARGET = 500;

export type Change = { direction: "up" | "down" | "same"; text: string } | null;

/** A total against the one before it: "▲ 12%", "▼ 8%", "Same", "▲ from 0"; null when both are 0. */
export function changeVsPrevious(current: number, previous: number): Change {
  if (current === 0 && previous === 0) return null;
  if (previous === 0) return { direction: "up", text: "from 0" };
  if (current === previous) return { direction: "same", text: "Same" };
  const percent = Math.round((Math.abs(current - previous) / previous) * 100);
  return { direction: current > previous ? "up" : "down", text: `${percent}%` };
}


/** What the comparison is against, e.g. "vs last week, same days", "vs the 30 days before". */
export function previousLabel(view: AnalysisView): string {
  if (view.range === "week") return view.weeksBack === 0 ? "vs last week, same days" : "vs the week before";
  return `vs the ${analysisRanges[view.range].span} before`;
}

/** Total, average per period (one decimal) and the busiest period of a series. */
export function seriesSummary(values: number[]): { total: number; average: number; max: number } {
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    total,
    average: values.length ? Math.round((total / values.length) * 10) / 10 : 0,
    max: values.length ? Math.max(...values) : 0,
  };
}

/** Clean y-axis ticks from 0 to at least `max`: steps of 1, 2, 2.5 or 5 times a power of ten. */
export function axisTicks(max: number, wanted = 4): number[] {
  if (max <= 0) return [0, 1];
  const rough = max / wanted;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((factor) => factor * power).find((candidate) => candidate >= rough && Number.isInteger(candidate)) ?? Math.max(1, Math.ceil(rough));
  const ticks: number[] = [];
  for (let value = 0; value < max + step; value += step) ticks.push(value);
  return ticks;
}
