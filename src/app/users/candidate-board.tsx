"use client";

// A Manager's candidates (People page): djinni + LinkedIn status filters, a search box, category
// tabs, and a short table (Candidate · Label · Contact · Djinni · flag + LinkedIn + bar · Active · ⋯). Everything filters in the
// browser; only the category is kept in the address, so a refresh keeps it.
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { useRouter } from "next/navigation";
import { Check, Copy, History, Mail, Phone, Search, UserPlus, X } from "lucide-react";
import { Button, LinkButton } from "@/app/ui/button";
import { PaginatedTable } from "@/app/components/paginated-table";
import { Badge, Count } from "@/app/ui/badge";
import { cn } from "@/app/ui/cn";
import {
  CandidateRowMenu,
  COPIED_EVENT,
  CopyableAccountField,
  DJINNI_STATUS_STYLES,
  DjinniStatusMenu,
  DjinniWordmark,
  LINKEDIN_STATUS_STYLES,
  LinkedInStatusMenu,
  ToggleCandidateAccountStatusForm,
} from "@/app/users/row-actions";
import { CANDIDATES_CHANNEL } from "@/app/users/candidate-tab";
import { CountryFlag } from "@/app/users/country-flag";
import { DJINNI_STATUS_LABELS, DJINNI_STATUSES, type DjinniStatus } from "@/server/users/djinni-status";
import { LINKEDIN_PROFILE_ITEMS, linkedInProfileStepColor } from "@/server/users/linkedin-profile";
import { LINKEDIN_STATUS_LABELS, LINKEDIN_STATUSES, type LinkedInStatus } from "@/server/users/linkedin-status";
import { labelTextColor } from "@/server/users/manager-category-color";

export type CandidateRowData = {
  id: string;
  name: string;
  categoryKey: string;
  categoryName: string;
  /** The Super Admin's colour for the category (null = none). */
  categoryColor: string | null;
  label: string;
  labelColor: string | null;
  email: string | null;
  phone: string | null;
  /** The profile's country as typed, and its two-letter code (null when not recognised). */
  country: string | null;
  countryCode: string | null;
  linkedinStatus: LinkedInStatus;
  linkedinChangedAt: string | null;
  /** The ticked share of the LinkedIn profile checklist; null = not filled in (no bar). */
  linkedinProfile: { percent: number; done: number; total: number; missing: string[] } | null;
  /** The djinni.co account signal (2026-12-06); only Live candidates get djinni jobs. */
  djinniStatus: DjinniStatus;
  djinniChangedAt: string | null;
  active: boolean;
  deleted: boolean;
  /** When the Manager deleted the candidate (ISO), shown on the Removed tab. */
  deletedAt: string | null;
  /** The deleted candidate's bids (null for a current candidate: not read). */
  bidCount: number | null;
  /** The profile's job titles, current job first then newest (for Copy career titles). */
  careerTitles: string[];
};

/** The tab's candidates as "Name: title, title, …", one per line, under a category heading. */
function careerTitlesText(candidates: CandidateRowData[]): string {
  const blocks: string[] = [];
  for (const candidate of candidates) {
    const heading = `${candidate.categoryName} candidates: career titles`;
    if (blocks[blocks.length - 1]?.split("\n")[0] !== heading) blocks.push(heading);
    blocks[blocks.length - 1] += `\n${candidate.name}: ${candidate.careerTitles.join(", ") || "(no experience)"}`;
  }
  return blocks.join("\n\n");
}

/** The Removed tab's key in the category row and in the address (?category=removed). */
const REMOVED = "removed";

const deletedOnFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "Europe/Berlin" });
const deletedAtFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" });

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** A soft tint of the Manager's label colour, readable in both themes (the text stays the theme's). */
function tint(color: string | null, amount: number): string | undefined {
  return color && HEX_COLOR.test(color) ? `color-mix(in srgb, ${color} ${amount}%, transparent)` : undefined;
}

function initials(name: string): string {
  const words = name.split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? "") + (words.length > 1 ? words[words.length - 1][0] : "")).toUpperCase() || "?";
}

function Avatar({ name, color, muted }: { name: string; color: string | null; muted: boolean }) {
  const style: CSSProperties | undefined = tint(color, 22)
    ? { backgroundColor: tint(color, 22), boxShadow: `inset 0 0 0 1px ${tint(color, 50)}` }
    : undefined;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-9 shrink-0 items-center justify-center rounded-full text-xs font-bold tracking-wide text-fg",
        !style && "bg-primary-soft text-primary-text ring-1 ring-inset ring-primary-ring",
        muted && "opacity-50",
      )}
      style={style}
    >
      {initials(name)}
    </span>
  );
}

/** The Manager's label as a solid chip in its colour (text in black or white, whichever reads). */
function LabelChip({ label, color }: { label: string; color: string | null }) {
  const valid = color && HEX_COLOR.test(color) ? color : null;
  return (
    <span
      className={cn(
        // (2026-12-20) At most 8.5rem wide, so a long label does not widen the table; hover shows it whole.
        "inline-flex max-w-[8.5rem] items-center truncate rounded-md px-2.5 py-1 text-xs font-semibold shadow-sm ring-1 ring-inset ring-black/10",
        !valid && "bg-line-soft text-fg-soft ring-line",
      )}
      style={valid ? { backgroundColor: valid, color: labelTextColor(valid) } : undefined}
      title={label}
    >
      <span className="truncate">{label}</span>
    </span>
  );
}

/**
 * The LinkedIn profile checklist as a segmented bar. Hovering an empty segment shows the item still
 * missing (2026-12-05): the empty segments are the missing items in the checklist's order.
 */
function LinkedInProfileBar({ completion: filled }: { completion: CandidateRowData["linkedinProfile"] }) {
  const completion = filled ?? {
    percent: 0,
    done: 0,
    total: LINKEDIN_PROFILE_ITEMS.length,
    missing: LINKEDIN_PROFILE_ITEMS.map((item) => item.label),
  };
  const summary = !filled
    ? "LinkedIn profile not filled in"
    : completion.missing.length
      ? `LinkedIn profile ${completion.done} of ${completion.total} · Missing: ${completion.missing.join(", ")}`
      : "LinkedIn profile complete";
  return (
    // (2026-12-05) One segment per checklist item, each filled step in its own colour (red first …
    // green last); no % text. Same height as the label chip (h-6, rounded-md), the segments inside it.
    <span className="inline-flex h-6 w-20 items-stretch gap-[3px] rounded-md bg-line-soft p-[3px] ring-1 ring-inset ring-line">
      {Array.from({ length: completion.total }, (_, index) => {
        if (index < completion.done) {
          return (
            <span
              aria-hidden="true"
              className="flex-1 rounded-[3px]"
              key={index}
              style={{ backgroundColor: linkedInProfileStepColor(index, completion.total) }}
            />
          );
        }
        const missing = completion.missing[index - completion.done] ?? "";
        return (
          // An empty segment: a tooltip with the missing item shows at once on hover.
          <span aria-hidden="true" className="group/seg relative flex-1 cursor-help rounded-[3px] bg-card/60 transition-colors hover:bg-line" key={index}>
            <span className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-2 hidden -translate-x-1/2 whitespace-nowrap rounded-md border border-line bg-card px-2 py-1 text-[11px] font-medium text-fg shadow-lg group-hover/seg:block">
              <span className="text-fg-faint">Missing:</span> {missing}
            </span>
          </span>
        );
      })}
      <span className="sr-only">{summary}</span>
    </span>
  );
}

/** The short "Copied" message at the bottom of the screen after a click-to-copy. */
function CopyToast() {
  const [message, setMessage] = useState<{ text: string; ok: boolean; at: number } | null>(null);
  useEffect(() => {
    const onCopied = (event: Event) => {
      const value = (event as CustomEvent<string | null>).detail;
      const text = value === null ? "Could not copy" : `Copied ${value.length > 42 ? `${value.slice(0, 40)}…` : value}`;
      setMessage({ text, ok: value !== null, at: Date.now() });
    };
    window.addEventListener(COPIED_EVENT, onCopied);
    return () => window.removeEventListener(COPIED_EVENT, onCopied);
  }, []);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(null), 1800);
    return () => clearTimeout(timer);
  }, [message]);
  return (
    <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-6 z-50 flex justify-center px-4">
      {message ? (
        <div className="flex max-w-full items-center gap-2 rounded-full border border-line bg-card px-4 py-2 text-sm font-medium text-fg shadow-lg" key={message.at}>
          {message.ok ? <Check aria-hidden="true" className="size-4 shrink-0 text-success" /> : <X aria-hidden="true" className="size-4 shrink-0 text-danger" />}
          <span className="truncate">{message.text}</span>
        </div>
      ) : null}
    </div>
  );
}

/** One part of the LinkedIn segmented control; the chosen one looks raised. */
function Segment({
  label,
  value,
  dot,
  active,
  onClick,
}: {
  label: string;
  value: number;
  dot?: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      aria-pressed={active}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-[8px] px-2 py-1 text-xs font-semibold transition-colors",
        "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary",
        active ? "bg-card text-fg shadow-sm ring-1 ring-line" : "text-fg-muted hover:text-fg",
      )}
      onClick={onClick}
      type="button"
    >
      {dot ? <span aria-hidden="true" className={cn("size-2 rounded-full", dot)} /> : null}
      {label}
      <span className={cn("tabular-nums", active ? "text-fg-muted" : "text-fg-faint")}>{value}</span>
    </button>
  );
}

export function CandidateBoard({
  candidates,
  initialCategory,
  djinniEnabled = false,
}: {
  candidates: CandidateRowData[];
  initialCategory: string;
  /** (2026-12-24) The Super Admin assigned Djinni to this Manager: its filter and column show. */
  djinniEnabled?: boolean;
}) {
  const [category, setCategory] = useState(initialCategory);
  const [linkedin, setLinkedin] = useState<LinkedInStatus | "all">("all");
  const [djinni, setDjinni] = useState<DjinniStatus | "all">("all");
  const [query, setQuery] = useState("");
  const [removedCategory, setRemovedCategory] = useState("all");
  const [titlesCopied, setTitlesCopied] = useState(false);
  const router = useRouter();
  // 2026-12-05: deleted candidates are only on the Removed tab; every other tab and count is current ones.
  const live = useMemo(() => candidates.filter((candidate) => !candidate.deleted), [candidates]);
  const removed = useMemo(() => candidates.filter((candidate) => candidate.deleted), [candidates]);

  // A candidate saved in its Edit tab: reload the rows here.
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(CANDIDATES_CHANNEL);
    channel.onmessage = (event) => {
      if (event.data === "saved") router.refresh();
    };
    return () => channel.close();
  }, [router]);

  // One tab per category, in the order the rows come (grouped A–Z by category).
  const categoryTabs = useMemo(() => {
    const tabs: { key: string; label: string; count: number; color?: string | null }[] = [];
    for (const candidate of live) {
      const tab = tabs.find((item) => item.key === candidate.categoryKey);
      if (tab) tab.count += 1;
      else tabs.push({ key: candidate.categoryKey, label: candidate.categoryName, count: 1, color: candidate.categoryColor });
    }
    return tabs;
  }, [live]);
  // The categories the deleted candidates are in, for the Removed tab's category choice.
  const removedCategories = useMemo(() => {
    const seen = new Map<string, string>();
    for (const candidate of removed) seen.set(candidate.categoryKey, candidate.categoryName);
    return [...seen].map(([key, label]) => ({ key, label }));
  }, [removed]);
  const activeCategory = category === REMOVED || categoryTabs.some((tab) => tab.key === category) ? category : "all";
  const onRemoved = activeCategory === REMOVED;
  const removedFilter = removedCategories.some((item) => item.key === removedCategory) ? removedCategory : "all";

  const inCategory = onRemoved
    ? (removedFilter === "all" ? removed : removed.filter((candidate) => candidate.categoryKey === removedFilter))
    : activeCategory === "all" ? live : live.filter((candidate) => candidate.categoryKey === activeCategory);
  const current = onRemoved ? [] : inCategory;
  const statusCounts = Object.fromEntries(
    LINKEDIN_STATUSES.map((status) => [status, current.filter((candidate) => candidate.linkedinStatus === status).length]),
  ) as Record<LinkedInStatus, number>;
  const djinniCounts = Object.fromEntries(
    DJINNI_STATUSES.map((status) => [status, current.filter((candidate) => candidate.djinniStatus === status).length]),
  ) as Record<DjinniStatus, number>;
  const activeCount = current.filter((candidate) => candidate.active).length;

  const needle = query.trim().toLowerCase();
  // The Djinni and LinkedIn filters work together (both must match).
  const shown = inCategory.filter((candidate) =>
    (onRemoved || linkedin === "all" || candidate.linkedinStatus === linkedin)
    && (onRemoved || djinni === "all" || candidate.djinniStatus === djinni)
    && (!needle || [candidate.name, candidate.email, candidate.phone, candidate.label, candidate.phone?.replace(/\s+/g, "")]
      .some((value) => value?.toLowerCase().includes(needle))));
  const groupCounts = new Map<string, number>();
  for (const candidate of shown) groupCounts.set(candidate.categoryKey, (groupCounts.get(candidate.categoryKey) ?? 0) + 1);

  function pickCategory(key: string) {
    setCategory(key);
    window.history.replaceState(null, "", key === "all" ? "/users" : `/users?category=${encodeURIComponent(key)}`);
  }

  const inactiveNote = current.length - activeCount > 0 ? `${activeCount} active · ${current.length - activeCount} inactive` : `${activeCount} active`;

  return (
    <div className="space-y-4">
      {/* (2026-12-05) The tabs and search stick under the top bar while the list scrolls, with Add
          candidate at their right end (a band in the page colour covers the rows passing behind). */}
      <div className="sticky top-(--header-height) z-30 -mx-1 -mt-1 bg-surface px-1 pb-1 pt-1">
      <div className="overflow-hidden rounded-card border border-line bg-card shadow-sm">
        {/* Row 1: the categories as tabs; the open one is underlined in its colour. */}
        <div className="flex flex-wrap items-center border-b border-line pr-4 max-sm:pb-2.5">
          {/* (2026-12-20) The tabs wrap onto a second line instead of scrolling out of sight, so every
              category and Removed stay visible on a laptop window; on a phone they take the whole row,
              with the buttons under them. (2026-12-24) Tighter tabs, so on a 1366px laptop at 100% zoom
              the tabs, the note and both buttons share one line. */}
          <nav aria-label="Candidate categories" className="flex min-w-0 flex-1 flex-wrap px-1.5 max-sm:basis-full">
            {[{ key: "all", label: "All", count: live.length, color: null }, ...categoryTabs].map((tab) => {
              const open = tab.key === activeCategory;
              const color = tab.color && HEX_COLOR.test(tab.color) ? tab.color : null;
              return (
                <button
                  aria-current={open ? "page" : undefined}
                  className={cn(
                    "relative inline-flex shrink-0 items-center gap-1.5 px-2.5 py-3 text-sm font-medium transition-colors",
                    open ? "text-fg" : "text-fg-muted hover:text-fg",
                  )}
                  key={tab.key}
                  onClick={() => pickCategory(tab.key)}
                  type="button"
                >
                  {color ? <span aria-hidden="true" className="size-2 shrink-0 rounded-full ring-1 ring-black/10" style={{ backgroundColor: color }} /> : null}
                  {tab.label}
                  <Count value={tab.count} />
                  <span
                    aria-hidden="true"
                    className={cn("absolute inset-x-2 bottom-0 h-0.5 rounded-full", open ? (color ? "" : "bg-primary") : "bg-transparent")}
                    style={open && color ? { backgroundColor: color } : undefined}
                  />
                </button>
              );
            })}
            {/* Deleted candidates, read-only, kept apart from the current ones (2026-12-05). */}
            <span aria-hidden="true" className="mx-1 my-3 w-px shrink-0 bg-line" />
            <button
              aria-current={onRemoved ? "page" : undefined}
              className={cn(
                "relative inline-flex shrink-0 items-center gap-1.5 px-2.5 py-3 text-sm font-medium transition-colors",
                onRemoved ? "text-fg" : "text-fg-muted hover:text-fg",
              )}
              onClick={() => pickCategory(REMOVED)}
              type="button"
            >
              {/* (2026-12-24) A history icon, not a bin: the tab is the record of past candidates. */}
              <History aria-hidden="true" className="size-3.5" />
              Removed
              <Count value={removed.length} />
              <span
                aria-hidden="true"
                className={cn("absolute inset-x-2 bottom-0 h-0.5 rounded-full", onRemoved ? "bg-danger" : "bg-transparent")}
              />
            </button>
          </nav>
          {/* (2026-12-24) Without the total: the open tab's badge already shows it. */}
          <span className="hidden shrink-0 pl-3 text-xs text-fg-faint xl:inline">
            {onRemoved ? `${inCategory.length} removed · read-only` : inactiveNote}
          </span>
          {/* (2026-12-09) Each candidate's career titles in this tab, for writing a new candidate's
              career with ChatGPT. */}
          {!onRemoved && inCategory.length ? (
            <Button
              className="ml-3 shrink-0"
              icon={titlesCopied ? <Check aria-hidden="true" className="size-4" /> : <Copy aria-hidden="true" className="size-4" />}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(careerTitlesText(inCategory));
                  setTitlesCopied(true);
                  window.setTimeout(() => setTitlesCopied(false), 2000);
                } catch {
                  setTitlesCopied(false);
                }
              }}
              size="sm"
              title="Copy every candidate's career titles in this tab"
              variant="secondary"
            >
              {titlesCopied ? "Copied" : "Copy career titles"}
            </Button>
          ) : null}
          <LinkButton
            className="ml-3 shrink-0"
            href="/users/new"
            icon={<UserPlus aria-hidden="true" className="size-4" />}
            rel="noopener"
            size="sm"
            target="_blank"
          >
            Add candidate
          </LinkButton>
        </div>

        {/* Row 2: search on the left, the LinkedIn filter on the right. (2026-12-24) The search box
            narrows (down to 14rem) so at 100% zoom on a laptop the filters stay on its line; when even
            that is too tight, the filters move to a line of their own and the search box widens again. */}
        <div className="flex flex-col gap-2 p-2.5 lg:flex-row lg:flex-wrap lg:items-center lg:gap-x-4">
          <label className="relative min-w-0 lg:min-w-56 lg:max-w-80 lg:flex-1">
            <span className="sr-only">Search candidates</span>
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-faint" />
            <input
              className="h-9 w-full rounded-control border border-line bg-subtle pl-9 pr-8 text-sm text-fg placeholder:text-fg-faint focus:border-primary-ring focus:bg-card focus:outline-none focus:ring-2 focus:ring-primary-soft"
              onChange={(event) => setQuery(event.target.value)}
              placeholder={onRemoved ? "Search removed profiles" : "Search name, email, phone or label"}
              type="text"
              value={query}
            />
            {query ? (
              <button
                aria-label="Clear search"
                className="absolute right-2 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded-full text-fg-faint hover:bg-line-soft hover:text-fg"
                onClick={() => setQuery("")}
                type="button"
              >
                <X aria-hidden="true" className="size-3.5" />
              </button>
            ) : null}
          </label>
          {onRemoved ? (
            <label className="flex shrink-0 items-center gap-2 text-xs font-semibold text-fg-muted lg:ml-auto">
              Category
              <select
                className="h-9 rounded-control border border-line bg-subtle px-2 text-xs font-medium text-fg focus:border-primary-ring focus:outline-none focus:ring-2 focus:ring-primary-soft"
                onChange={(event) => setRemovedCategory(event.target.value)}
                value={removedFilter}
              >
                <option value="all">All · {removed.length}</option>
                {removedCategories.map((item) => (
                  <option key={item.key} value={item.key}>
                    {item.label} · {removed.filter((candidate) => candidate.categoryKey === item.key).length}
                  </option>
                ))}
              </select>
            </label>
          ) : (
          // (2026-12-20) The Djinni and LinkedIn filters wrap (each name with its buttons) instead of
          // being cut off at the right edge.
          <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 lg:ml-auto lg:justify-end">
            {query || linkedin !== "all" || djinni !== "all" ? (
              <button
                className="shrink-0 text-xs font-semibold text-primary-text hover:underline"
                onClick={() => {
                  setQuery("");
                  setLinkedin("all");
                  setDjinni("all");
                }}
                type="button"
              >
                Clear filters
              </button>
            ) : null}
            {/* The Djinni filter (2026-12-06), its logo as the label, before LinkedIn's. Only when the
                Super Admin assigned Djinni to this Manager (2026-12-24). */}
            {djinniEnabled ? (
            <div className="flex min-w-0 items-center gap-2.5">
            <span className="shrink-0" title="Djinni">
              <DjinniWordmark className="text-[12.5px]" />
              <span className="sr-only">Djinni</span>
            </span>
            <div aria-label="Djinni status filter" className="inline-flex min-w-0 flex-wrap gap-0.5 rounded-control border border-line bg-subtle p-0.5" role="group">
              <Segment active={djinni === "all"} label="All" onClick={() => setDjinni("all")} value={inCategory.length} />
              {(["live", "none", "blocked"] as const).map((status) => (
                <Segment
                  active={djinni === status}
                  dot={DJINNI_STATUS_STYLES[status].dot}
                  key={status}
                  label={DJINNI_STATUS_LABELS[status]}
                  onClick={() => setDjinni(djinni === status ? "all" : status)}
                  value={djinniCounts[status]}
                />
              ))}
            </div>
            </div>
            ) : null}
            <div className="flex min-w-0 items-center gap-2.5">
            <span className="shrink-0 text-xs font-semibold text-fg-muted">LinkedIn</span>
            <div aria-label="LinkedIn status filter" className="inline-flex min-w-0 flex-wrap gap-0.5 rounded-control border border-line bg-subtle p-0.5" role="group">
              <Segment active={linkedin === "all"} label="All" onClick={() => setLinkedin("all")} value={inCategory.length} />
              {(["live", "applying", "none", "blocked"] as const).map((status) => (
                <Segment
                  active={linkedin === status}
                  dot={LINKEDIN_STATUS_STYLES[status].dot}
                  key={status}
                  label={LINKEDIN_STATUS_LABELS[status]}
                  onClick={() => setLinkedin(linkedin === status ? "all" : status)}
                  value={statusCounts[status]}
                />
              ))}
            </div>
            </div>
          </div>
          )}
        </div>
      </div>
      </div>

      {onRemoved ? (
        <PaginatedTable
          alignMiddle
          dense
          columns={[
            { label: "Candidate", className: "w-[22%]" },
            { label: "Category", className: "w-[11%]" },
            { label: "Label", className: "w-[15%]" },
            { label: "Contact", className: "w-[24%]" },
            { label: "Deleted on", className: "w-[12%]" },
            { label: "Bids", className: "w-[8%]" },
            { label: "Actions", className: "w-[8%] text-right", header: <span className="sr-only">Actions</span> },
          ]}
          emptyMessage={removed.length ? "No removed profiles match" : "No removed profiles. A deleted candidate shows here, read-only."}
          key={`${REMOVED}|${removedFilter}|${needle}`}
          rows={shown.map((candidate) => ({
            id: candidate.id,
            cells: [
              <div className="flex min-w-0 items-center gap-3" key="candidate">
                <Avatar color={candidate.labelColor} muted name={candidate.name} />
                <CopyableAccountField
                  ariaLabel={`Copy full name for ${candidate.name}`}
                  className="font-semibold text-fg-muted"
                  value={candidate.name}
                >
                  <span className="truncate">{candidate.name}</span>
                </CopyableAccountField>
              </div>,
              <span className="text-xs text-fg-soft" key="category">{candidate.categoryName}</span>,
              candidate.label ? (
                <CopyableAccountField ariaLabel={`Copy label for ${candidate.name}`} key="label" value={candidate.label}>
                  <LabelChip color={candidate.labelColor} label={candidate.label} />
                </CopyableAccountField>
              ) : (
                <span className="text-xs text-fg-faint" key="label">No label</span>
              ),
              <div className="min-w-0 space-y-1 text-[13px]" key="contact">
                {candidate.email ? (
                  <CopyableAccountField ariaLabel={`Copy email for ${candidate.name}`} className="text-fg-soft" icon value={candidate.email}>
                    <Mail aria-hidden="true" className="size-3.5 shrink-0 text-fg-faint" />
                    <span className="truncate">{candidate.email}</span>
                  </CopyableAccountField>
                ) : <span className="block text-fg-faint">No email</span>}
                {candidate.phone ? (
                  <CopyableAccountField ariaLabel={`Copy phone for ${candidate.name}`} className="text-fg-muted" icon value={candidate.phone}>
                    <Phone aria-hidden="true" className="size-3.5 shrink-0 text-fg-faint" />
                    <span className="truncate tabular-nums">{candidate.phone}</span>
                  </CopyableAccountField>
                ) : null}
              </div>,
              candidate.deletedAt ? (
                <span className="whitespace-nowrap text-xs tabular-nums text-fg-soft" key="deleted" title={`${deletedAtFormat.format(new Date(candidate.deletedAt))} (CET)`}>
                  {deletedOnFormat.format(new Date(candidate.deletedAt))}
                </span>
              ) : (
                <span className="text-xs text-fg-faint" key="deleted">—</span>
              ),
              <span className="text-sm font-semibold tabular-nums text-fg-soft" key="bids">{(candidate.bidCount ?? 0).toLocaleString()}</span>,
              <CandidateRowMenu
                active={candidate.active}
                candidateName={candidate.name}
                deleted
                key="actions"
                userId={candidate.id}
              />,
            ],
          }))}
        />
      ) : (
      <PaginatedTable
        // Every cell centred on the row's height (2026-12-05).
        alignMiddle
        // (2026-12-20) Narrower padding so the whole row, Active and the menu included, fits a laptop window.
        dense
        columns={[
          { label: "Candidate", className: "w-[19%]" },
          // Without Djinni its width goes to Label and Contact.
          { label: "Label", className: djinniEnabled ? "w-[14%]" : "w-[18%]" },
          { label: "Contact", className: djinniEnabled ? "w-[24%]" : "w-[29%]" },
          // (2026-12-06) Djinni, then LinkedIn with its profile bar beside the badge (no Profile column).
          // (2026-12-24) No Country column: the flag sits left of the LinkedIn badge. Djinni only for a
          // Manager the Super Admin assigned it to.
          ...(djinniEnabled ? [{ label: "Djinni", className: "w-[9%]" }] : []),
          { label: "LinkedIn", className: "w-[21%]" },
          { label: "Active", className: "w-[8%]" },
          { label: "Actions", className: "w-[5%] text-right", header: <span className="sr-only">Actions</span> },
        ]}
        emptyMessage={candidates.length ? "No candidates match" : "No candidate accounts yet"}
        key={`${activeCategory}|${linkedin}|${djinni}|${needle}`}
        rows={shown.map((candidate) => ({
          id: candidate.id,
          // On a category tab every row has the same category, so the heading row is left out.
          group: activeCategory === "all" ? `${candidate.categoryName} · ${groupCounts.get(candidate.categoryKey) ?? 0}` : undefined,
          cells: [
            <div className="flex min-w-0 items-center gap-2.5" key="candidate">
              <Avatar color={candidate.labelColor} muted={candidate.deleted || !candidate.active} name={candidate.name} />
              <div className="min-w-0">
                <CopyableAccountField
                  ariaLabel={`Copy full name for ${candidate.name}`}
                  className={cn("font-semibold", candidate.deleted || !candidate.active ? "text-fg-muted" : "text-fg")}
                  value={candidate.name}
                >
                  <span className="truncate">{candidate.name}</span>
                </CopyableAccountField>
              </div>
            </div>,
            candidate.label ? (
              <CopyableAccountField ariaLabel={`Copy label for ${candidate.name}`} key="label" value={candidate.label}>
                <LabelChip color={candidate.labelColor} label={candidate.label} />
              </CopyableAccountField>
            ) : (
              <span className="text-xs text-fg-faint" key="label">No label</span>
            ),
            <div className="min-w-0 space-y-1 text-[13px]" key="contact">
              {candidate.email ? (
                <CopyableAccountField ariaLabel={`Copy email for ${candidate.name}`} className="text-fg-soft" icon value={candidate.email}>
                  <Mail aria-hidden="true" className="size-3.5 shrink-0 text-fg-faint" />
                  <span className="truncate">{candidate.email}</span>
                </CopyableAccountField>
              ) : <span className="block text-fg-faint">No email</span>}
              {candidate.phone ? (
                <div>
                  <CopyableAccountField ariaLabel={`Copy phone for ${candidate.name}`} className="text-fg-muted" icon value={candidate.phone}>
                    <Phone aria-hidden="true" className="size-3.5 shrink-0 text-fg-faint" />
                    <span className="truncate tabular-nums">{candidate.phone}</span>
                  </CopyableAccountField>
                </div>
              ) : <span className="block text-fg-faint">No phone</span>}
            </div>,
            // Djinni (2026-12-06): its badge opens its status menu. Only when assigned (2026-12-24).
            ...(!djinniEnabled ? [] : [candidate.deleted ? (
              <span className="text-xs text-fg-faint" key="djinni">—</span>
            ) : (
              <DjinniStatusMenu
                candidateName={candidate.name}
                changedAt={candidate.djinniChangedAt}
                key="djinni"
                status={candidate.djinniStatus}
                userId={candidate.id}
              />
            )]),
            // LinkedIn: its badge with the profile checklist bar beside it (2026-12-06; not filled in =
            // the bar empty). (2026-12-24) The profile country's flag first; hover shows the name.
            <div className="flex items-center gap-1.5" key="linkedin">
              {candidate.countryCode || candidate.country
                ? <CountryFlag className="mr-1 shrink-0" code={candidate.countryCode} name={candidate.country} />
                // No country: an empty slot the flag's width, so the LinkedIn badges stay in line.
                : <span aria-hidden="true" className="mr-1 w-6 shrink-0" />}
              {candidate.deleted ? (
                <span className="text-xs text-fg-faint">—</span>
              ) : (
                <LinkedInStatusMenu
                  candidateName={candidate.name}
                  changedAt={candidate.linkedinChangedAt}
                  status={candidate.linkedinStatus}
                  userId={candidate.id}
                />
              )}
              <LinkedInProfileBar completion={candidate.linkedinProfile} />
            </div>,
            candidate.deleted ? (
              <Badge key="status" tone="danger">Deleted</Badge>
            ) : (
              <ToggleCandidateAccountStatusForm active={candidate.active} candidateName={candidate.name} key="status" userId={candidate.id} />
            ),
            <CandidateRowMenu
              active={candidate.active}
              candidateName={candidate.name}
              deleted={candidate.deleted}
              key="actions"
              userId={candidate.id}
            />,
          ],
        }))}
      />
      )}
      <CopyToast />
    </div>
  );
}
