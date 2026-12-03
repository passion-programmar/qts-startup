"use client";

// The Interviews calendar, like Google Calendar: Day and Week show a 24-hour grid with each round as a
// block at its time (rounds at the same time sit side by side) and a red line at the current time;
// Month shows each day's rounds as short lines. Clicking a round opens its details. Times are in the
// Manager's zone, with the optional second zone beside the hours.
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useInterviewChoices } from "@/app/interviews/interview-context";
import { DetailsCard } from "@/app/interviews/interview-details";
import { InterviewHoverCard, type Hovered } from "@/app/interviews/interview-hover-card";
import type { InterviewRecord } from "@/app/interviews/interview-dialog";
import { categoryColors, colorOf, type CategoryColor } from "@/app/interviews/category-colors";
import { isEndedResult, resultLabel, resultLook, stepLabel } from "@/server/interviews/interview-values";
import { interviewsHref, type InterviewsQuery } from "@/server/interviews/interviews-query";
import { weekdayOf, zonedDay, zonedMoment, zonedTime, zonedTime12, zoneShortName } from "@/server/interviews/zone-time";

/**
 * (2026-12-02, the Manager: "only scroll inside the calendar") A calendar box takes the screen's height left
 * below it, then gives back whatever the page still overflows, so the page itself never scrolls. The box
 * reads it as --calendar-height. Used by the hours grid (Day, Week) and the month grid.
 */
function useFitToScreen(ref: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    // Every box around the calendar that can scroll (the app's own main area as well as the page).
    const scrollers = () => {
      const found: Element[] = [document.scrollingElement || document.documentElement];
      for (let node = box.parentElement; node && node !== document.body; node = node.parentElement) {
        if (/auto|scroll/.test(getComputedStyle(node).overflowY)) found.push(node);
      }
      return found;
    };
    const overflow = () => Math.max(0, ...scrollers().map((node) => node.scrollHeight - node.clientHeight));
    const fit = () => {
      box.style.setProperty("--calendar-height", `${Math.max(200, window.innerHeight - box.getBoundingClientRect().top - 16)}px`);
      // Whatever still overflows (padding below, a border, a rounding pixel) is taken off the calendar.
      for (let round = 0; round < 3; round += 1) {
        const over = overflow();
        if (over <= 0) break;
        box.style.setProperty("--calendar-height", `${Math.max(200, box.clientHeight - over - 1)}px`);
      }
    };
    fit();
    const later = setTimeout(fit, 300);
    window.addEventListener("resize", fit);
    // Anything above it changing size later (fonts, the clocks, a toolbar wrapping) measures it again.
    let pending = 0;
    const watcher = typeof ResizeObserver === "function"
      ? new ResizeObserver(() => { cancelAnimationFrame(pending); pending = requestAnimationFrame(fit); })
      : null;
    watcher?.observe(document.body);
    return () => { clearTimeout(later); cancelAnimationFrame(pending); watcher?.disconnect(); window.removeEventListener("resize", fit); };
  }, [ref]);
}

const HOUR_HEIGHT = 56;
const weekdayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

type Colors = Map<string, CategoryColor>;
type HoverHandler = (record: InterviewRecord | null, element?: HTMLElement) => void;

/** Pointer and keyboard focus show a round's hover card; leaving hides it. */
function hoverProps(record: InterviewRecord, onHover: HoverHandler) {
  return {
    onMouseEnter: (event: React.MouseEvent<HTMLElement>) => onHover(record, event.currentTarget),
    onMouseLeave: () => onHover(null),
    onFocus: (event: React.FocusEvent<HTMLElement>) => onHover(record, event.currentTarget),
    onBlur: () => onHover(null),
  };
}

/** What a round shows in the calendar: caller - step - job title - company - account; "??" when no caller is chosen yet. */
// (2026-12-02) The step as its own small card before the round's card: its own colour, a short word (a letter
// in a narrow lane), a ✓ once Passed. One palette with the details window and the track (2026-12-02): Intro
// grey, Tech violet, Final fuchsia, Offer green, none of them a category's colour (red, orange, blue).
const STEP_CHIP: Record<InterviewRecord["step"], { background: string; text: string; word: string }> = {
  intro: { background: "#64748b", text: "#ffffff", word: "INTRO" },
  tech: { background: "#7c3aed", text: "#ffffff", word: "TECH" },
  final: { background: "#c026d3", text: "#ffffff", word: "FINAL" },
  offer: { background: "#059669", text: "#ffffff", word: "OFFER" },
};
function StepCard({ record, narrow, className = "" }: { record: InterviewRecord; narrow?: boolean; className?: string }) {
  const chip = STEP_CHIP[record.step];
  return (
    <span
      // (2026-12-03) Never on two lines ("INTRO" / "·1"): one line, at least the old width so cards still line up.
      className={`flex shrink-0 items-center justify-center whitespace-nowrap rounded-l-md px-1 text-[9px] font-bold tracking-wider ${narrow ? "min-w-4" : "min-w-12"} ${className}`}
      style={{ backgroundColor: chip.background, color: chip.text }}
      title={stepLabel(record.step)}
    >
      {narrow ? chip.word[0] : chip.word}{record.round ? (narrow ? record.round : ` ·${record.round}`) : ""}{record.result === "passed" && " ✓"}
    </span>
  );
}
/**
 * (2026-12-02) A job's tag: two letters of its company in a dark chip whose ring colour comes from the job's
 * track, the same on every round of that job (two jobs at one company: same letters, other rings).
 */
function jobLetters(company: string): string {
  const words = company.replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? "?").slice(0, 2);
  return letters.toUpperCase();
}
function trackHue(trackId: string): number {
  let hash = 0;
  for (const char of trackId) hash = (hash * 31 + char.charCodeAt(0)) % 360;
  return hash;
}
function JobTag({ record }: { record: InterviewRecord }) {
  return (
    <span
      className="mr-1 inline-flex h-4 min-w-6 shrink-0 items-center justify-center rounded px-1 align-[1px] text-[9px] font-bold tracking-wide"
      style={{ backgroundColor: "rgba(15,23,42,0.55)", color: "#ffffff", boxShadow: `inset 0 0 0 1.5px hsl(${trackHue(record.trackId)} 85% 60%)` }}
      title={`${record.company} · ${record.jobTitle}`}
    >
      {jobLetters(record.company)}
    </span>
  );
}

/** A round's text without its step (the step card shows it). */
function roundRest(record: InterviewRecord): string {
  return [record.callerName ?? "??", record.jobTitle, record.company, record.candidateName].join(" · ");
}


function minutesOf(time: string): number {
  const [hour, minute] = time.split(":").map(Number);
  return (hour ?? 0) * 60 + (minute ?? 0);
}

type Placed = { record: InterviewRecord; top: number; height: number; lane: number; lanes: number };

/** The rounds on one day of the grid, clipped to the day, with side-by-side lanes for overlaps. */
function placeDay(day: string, records: InterviewRecord[], zone: string, hourHeight = HOUR_HEIGHT): Placed[] {
  const pieces = records.flatMap((record) => {
    const start = new Date(record.startsAt);
    const end = new Date(record.endsAt);
    const startDay = zonedDay(start, zone);
    const endDay = zonedDay(end, zone);
    if (startDay > day || endDay < day || (endDay === day && startDay < day && zonedTime(end, zone) === "00:00")) return [];
    const from = startDay === day ? minutesOf(zonedTime(start, zone)) : 0;
    const to = endDay === day ? minutesOf(zonedTime(end, zone)) : 24 * 60;
    if (to <= from) return [];
    return [{ record, from, to }];
  }).sort((a, b) => a.from - b.from || b.to - a.to);

  const placed: Placed[] = [];
  let group: { piece: (typeof pieces)[number]; lane: number }[] = [];
  let groupEnd = -1;
  const flush = () => {
    const lanes = Math.max(1, ...group.map((entry) => entry.lane + 1));
    for (const entry of group) {
      placed.push({
        record: entry.piece.record,
        top: (entry.piece.from / 60) * hourHeight,
        height: Math.max(((entry.piece.to - entry.piece.from) / 60) * hourHeight - 2, 18),
        lane: entry.lane,
        lanes,
      });
    }
    group = [];
  };
  for (const piece of pieces) {
    if (group.length && piece.from >= groupEnd) flush();
    const laneEnds: number[] = [];
    for (const entry of group) laneEnds[entry.lane] = Math.max(laneEnds[entry.lane] ?? 0, entry.piece.to);
    let lane = laneEnds.findIndex((laneEnd) => laneEnd <= piece.from);
    if (lane === -1) lane = laneEnds.length;
    group.push({ piece, lane });
    groupEnd = Math.max(groupEnd, piece.to);
  }
  flush();
  return placed;
}

export function InterviewCalendar({
  mode,
  days,
  month,
  records,
  query,
}: {
  mode: "day" | "week" | "month";
  // Day: one day; Week: seven; Month: the 42 days of the six weeks shown.
  days: string[];
  // Month mode: "YYYY-MM" of the month itself (other days are dimmed).
  month: string;
  records: InterviewRecord[];
  query: InterviewsQuery;
}) {
  const { settings, categories } = useInterviewChoices();
  // Each round is coloured by its category (AI/ML red, DevOps blue, the others their own colour).
  const colors = useMemo(() => categoryColors(categories), [categories]);
  const [selected, setSelected] = useState<InterviewRecord | null>(null);
  // A round shown in the details card follows its newest version after a save.
  const shown = selected ? records.find((record) => record.id === selected.id) ?? null : null;
  // The round under the pointer (or focused), for its hover card; gone once a round is opened.
  const [hovered, setHovered] = useState<Hovered | null>(null);
  // (2026-12-02, the Manager: close at once.) Leaving the card closes it immediately; leaving a round waits only
  // 0.1 s, just long enough to cross onto its card (to Copy).
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const keepCard = () => clearTimeout(hideTimer.current);
  const hideCard = () => { clearTimeout(hideTimer.current); hideTimer.current = setTimeout(() => setHovered(null), 100); };
  const hideCardNow = () => { clearTimeout(hideTimer.current); setHovered(null); };
  useEffect(() => () => clearTimeout(hideTimer.current), []);
  const hover: HoverHandler = (record, element) => {
    if (record && element) { keepCard(); setHovered({ record, rect: element.getBoundingClientRect() }); } else hideCard();
  };
  const open = (record: InterviewRecord) => { keepCard(); setHovered(null); setSelected(record); };

  return (
    <>
      <CategoryKey colors={colors} records={records} />
      {mode === "month"
        ? <MonthGrid colors={colors} days={days} month={month} onHover={hover} onOpen={open} query={query} records={records} zone={settings.timeZone} />
        : <TimeGrid colors={colors} days={days} onHover={hover} onOpen={open} query={query} records={records} />}
      {hovered && !selected && <InterviewHoverCard color={colorOf(colors, hovered.record.category)} hovered={hovered} key={hovered.record.id} onEnter={keepCard} onLeave={hideCardNow} />}
      {selected && <DetailsCard onClose={() => setSelected(null)} record={shown ?? selected} />}
    </>
  );
}

/** The colour of each category shown in the calendar, so a block's colour can be read at a glance. */
function CategoryKey({ colors, records }: { colors: Colors; records: InterviewRecord[] }) {
  const shown = [...new Set(records.map((record) => record.category ?? ""))].sort((a, b) => a.localeCompare(b));
  if (!shown.length) return null;
  return (
    <ul aria-label="Category colours" className="mb-2 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-slate-600">
      {shown.map((name) => (
        <li className="flex items-center gap-1.5" key={name || "none"}>
          <span aria-hidden="true" className="size-3 rounded-sm" style={{ backgroundColor: colorOf(colors, name || null).background }} />
          {name || "No category"}
        </li>
      ))}
    </ul>
  );
}

function TimeGrid({ colors, days, records, onHover, onOpen, query }: { colors: Colors; days: string[]; records: InterviewRecord[]; onHover: HoverHandler; onOpen: (record: InterviewRecord) => void; query: InterviewsQuery }) {
  const { settings, today } = useInterviewChoices();
  const zone = settings.timeZone;
  const second = settings.secondTimeZone;
  const scrollRef = useRef<HTMLDivElement>(null);
  // The current time is read in the browser only (the server's clock would not match it), every minute.
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    const tick = () => setNow(new Date());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 60_000);
    return () => { clearTimeout(first); clearInterval(timer); };
  }, []);
  // (2026-12-02) Hour rows: 48px on a short screen, 56px from 900px tall (the Manager: a little bigger to read).
  const [hourHeight, setHourHeight] = useState(HOUR_HEIGHT);
  useEffect(() => {
    const pick = () => setHourHeight(window.innerHeight < 900 ? 48 : HOUR_HEIGHT);
    pick();
    window.addEventListener("resize", pick);
    return () => window.removeEventListener("resize", pick);
  }, []);
  const placedByDay = useMemo(() => days.map((day) => placeDay(day, records, zone, hourHeight)), [days, records, zone, hourHeight]);

  useFitToScreen(scrollRef);

  // Opens scrolled an hour before the current time when today is shown (2026-12-02), else before the first round
  // (or 7:00), like Google Calendar.
  useEffect(() => {
    const firstMinutes = Math.min(7 * 60, ...placedByDay.flat().map((entry) => (entry.top / hourHeight) * 60));
    const current = new Date();
    const target = days.includes(zonedDay(current, zone)) ? minutesOf(zonedTime(current, zone)) : firstMinutes;
    if (scrollRef.current) scrollRef.current.scrollTop = Math.max(0, (target / 60 - 1) * hourHeight);
    // Only when the shown days or the hour size change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days.join(), hourHeight]);

  const gutters = second ? 2 : 1;
  const columns = `repeat(${gutters}, 3.5rem) repeat(${days.length}, minmax(0, 1fr))`;
  const nowTop = now && days.includes(zonedDay(now, zone)) ? (minutesOf(zonedTime(now, zone)) / 60) * hourHeight : null;
  const nowDay = now ? zonedDay(now, zone) : "";
  const hours = Array.from({ length: 24 }, (_, hour) => hour);

  return (
    // (2026-12-02) Narrow screens (a phone): the week keeps readable columns and scrolls sideways inside the card;
    // the card used to cut its right days off.
    <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className={days.length > 1 ? "min-w-[640px]" : ""}>
        <div className="grid border-b border-slate-200" style={{ gridTemplateColumns: columns }}>
          {second && <div className="flex items-end justify-end px-1.5 pb-1 text-[10px] text-slate-400">{zoneShortName(second)}</div>}
          <div className="flex items-end justify-end px-1.5 pb-1 text-[10px] text-slate-500">{zoneShortName(zone)}</div>
          {days.map((day) => {
            const isToday = day === today;
            return (
              <Link className="flex flex-col items-center gap-0.5 border-l border-slate-100 py-2 hover:bg-slate-50 [@media(max-height:900px)]:flex-row [@media(max-height:900px)]:justify-center [@media(max-height:900px)]:gap-2 [@media(max-height:900px)]:py-1.5" href={interviewsHref(query, { mode: "day", date: day })} key={day} scroll={false}>
                <span className={`text-[11px] font-medium uppercase tracking-wide ${isToday ? "text-blue-600" : "text-slate-500"}`}>{weekdayNames[weekdayOf(day)]}</span>
                <span className={`flex size-10 items-center justify-center rounded-full text-xl [@media(max-height:900px)]:size-8 [@media(max-height:900px)]:text-base ${isToday ? "bg-blue-600 text-white" : "text-slate-800"}`}>{Number(day.slice(8))}</span>
              </Link>
            );
          })}
        </div>
        {/* (2026-12-02) Sized to the screen in the effect above, so only the calendar scrolls, never the page. */}
        <div className="h-[var(--calendar-height,calc(100dvh-280px))] min-h-[200px] overflow-y-auto" onScroll={() => onHover(null)} ref={scrollRef} style={{ transitionProperty: "none" }}>
          <div className="relative grid" style={{ gridTemplateColumns: columns, height: 24 * hourHeight }}>
            {second && (
              <div className="relative">
                {hours.map((hour) => hour > 0 && (
                  <span className="absolute right-1.5 -translate-y-1/2 text-[10px] text-slate-400" key={hour} style={{ top: hour * hourHeight }}>
                    {zonedTime12(zonedMoment(days[0] ?? today, `${String(hour).padStart(2, "0")}:00`, zone), second).replace(":00 ", " ")}
                  </span>
                ))}
              </div>
            )}
            <div className="relative">
              {hours.map((hour) => hour > 0 && (
                <span className="absolute right-1.5 -translate-y-1/2 whitespace-nowrap text-[10px] font-semibold text-slate-600" key={hour} style={{ top: hour * hourHeight }}>
                  {hour % 12 || 12} {hour < 12 ? "AM" : "PM"}
                </span>
              ))}
            </div>
            {days.map((day, dayIndex) => (
              <div
                className="relative border-l border-slate-100"
                key={day}
                style={{ backgroundImage: "linear-gradient(to bottom, rgba(148,163,184,0.25) 1px, transparent 1px)", backgroundSize: `100% ${hourHeight}px` }}
              >
                {placedByDay[dayIndex]?.map((entry) => {
                  const crossedOut = isEndedResult(entry.record.result);
                  const color = colorOf(colors, entry.record.category);
                  return (
                    <button
                      className={`absolute flex gap-0.5 text-left text-[11px] leading-tight hover:brightness-110 focus:outline-none focus:ring-2 focus:ring-indigo-300`}
                      key={entry.record.id}
                      onClick={() => onOpen(entry.record)}
                      style={{ top: entry.top, height: entry.height, left: `calc(${(entry.lane / entry.lanes) * 100}% + 2px)`, width: `calc(${100 / entry.lanes}% - 4px)` }}
                      {...hoverProps(entry.record, onHover)}
                      type="button"
                    >
                      <StepCard narrow={entry.lanes > 1 && days.length > 1} record={entry.record} />
                      {/* The round's card: as many whole lines as it has room for, the last one ending in "…". */}
                      <span className="min-w-0 flex-1 overflow-hidden rounded-r-md px-1.5 py-0.5 shadow-sm ring-1 ring-black/20" style={blockLook(color, entry.record.result)}>
                        <span
                          className={`break-words font-semibold ${crossedOut ? "line-through" : ""}`}
                          style={{ display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitLineClamp: Math.max(1, Math.floor((entry.height - 4) / 14)), overflow: "hidden" }}
                        >
                          <JobTag record={entry.record} /><ResultTag result={entry.record.result} />{roundRest(entry.record)}
                        </span>
                      </span>
                    </button>
                  );
                })}
                {nowTop !== null && day === nowDay && (
                  <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 z-10" style={{ top: nowTop }}>
                    <span className="absolute -left-1.5 -top-1.5 size-3 rounded-full bg-red-500" />
                    <span className="block h-0.5 bg-red-500" />
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function MonthGrid({ colors, days, month, records, zone, onHover, onOpen, query }: { colors: Colors; onHover: HoverHandler; days: string[]; month: string; records: InterviewRecord[]; zone: string; onOpen: (record: InterviewRecord) => void; query: InterviewsQuery }) {
  const { today } = useInterviewChoices();
  const monthRef = useRef<HTMLDivElement>(null);
  useFitToScreen(monthRef);
  const byDay = useMemo(() => {
    const map = new Map<string, InterviewRecord[]>();
    for (const record of records) {
      const day = zonedDay(new Date(record.startsAt), zone);
      map.set(day, [...(map.get(day) ?? []), record]);
    }
    return map;
  }, [records, zone]);

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="grid grid-cols-7 border-b border-slate-200">
        {weekdayNames.map((name) => <div className="py-2 text-center text-[11px] font-medium uppercase tracking-wide text-slate-500" key={name}>{name}</div>)}
      </div>
      {/* (2026-12-02) Fitted to the screen like the hours grid: only the weeks scroll, never the page. */}
      <div className="grid h-[var(--calendar-height,calc(100dvh-240px))] min-h-[200px] auto-rows-[minmax(6.5rem,1fr)] grid-cols-7 overflow-y-auto" ref={monthRef} style={{ transitionProperty: "none" }}>
        {days.map((day, index) => {
          const dayRecords = byDay.get(day) ?? [];
          const inMonth = day.startsWith(month);
          const isToday = day === today;
          return (
            <div className={`border-slate-100 p-1 ${index % 7 ? "border-l" : ""} ${index >= 7 ? "border-t" : ""} ${inMonth ? "" : "bg-slate-50/60"}`} key={day}>
              <Link
                className={`mx-auto mb-1 flex size-7 items-center justify-center rounded-full text-xs font-medium ${isToday ? "bg-blue-600 text-white" : inMonth ? "text-slate-700 hover:bg-slate-100" : "text-slate-400 hover:bg-slate-100"}`}
                href={interviewsHref(query, { mode: "day", date: day })}
                scroll={false}
              >
                {Number(day.slice(8))}
              </Link>
              <div className="space-y-0.5">
                {dayRecords.slice(0, 3).map((record) => (
                  <button className="flex w-full items-stretch gap-0.5 text-left text-[11px] font-medium hover:brightness-110" key={record.id} onClick={() => onOpen(record)} {...hoverProps(record, onHover)} type="button">
                    <StepCard className="py-0.5" record={record} />
                    <span className="flex min-w-0 flex-1 items-center gap-1.5 truncate rounded-r px-1 py-0.5" style={blockLook(colorOf(colors, record.category), record.result)}>
                      <JobTag record={record} />
                      <ResultTag result={record.result} />
                      <span className="truncate font-medium">{roundRest(record)}</span>
                    </span>
                  </button>
                ))}
                {dayRecords.length > 3 && (
                  <Link className="block px-1 text-[11px] font-semibold text-slate-600 hover:underline" href={interviewsHref(query, { mode: "day", date: day })} scroll={false}>
                    {dayRecords.length - 3} more
                  </Link>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * A round's block: its category colour, a bar on the left in the result's colour once it has one,
 * and stripes over a round that ended (Rejected, No-show, Cancelled), so the result shows at a glance.
 */
function blockLook(color: CategoryColor, result: InterviewRecord["result"]): React.CSSProperties {
  const look = resultLook[result];
  return {
    backgroundColor: color.background,
    color: color.text,
    ...(result === "waiting" ? {} : { boxShadow: `inset 4px 0 0 ${look.background}` }),
    ...(isEndedResult(result)
      ? { backgroundImage: "repeating-linear-gradient(135deg, rgba(15,23,42,0.45) 0 6px, rgba(15,23,42,0.15) 6px 12px)" }
      : {}),
  };
}

/** The result as a small tag at the start of a round's text; none while Waiting. */
function ResultTag({ result }: { result: InterviewRecord["result"] }) {
  if (result === "waiting") return null;
  const look = resultLook[result];
  return (
    <span className="mr-1 inline-flex items-center gap-0.5 rounded px-1 align-[1px] text-[10px] font-bold uppercase leading-[14px] no-underline" style={{ backgroundColor: look.background, color: look.text, textDecoration: "none" }}>
      {look.symbol} {resultLabel(result)}
    </span>
  );
}
