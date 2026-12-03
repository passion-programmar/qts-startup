"use client";

import { Download } from "lucide-react";
import { useEffect, useState } from "react";
import { LoadingIcon } from "@/app/components/loading-icon";
import { urlsAddedOnDayAction } from "@/app/components/export-urls-action";
import { romaniaClock } from "@/lib/romania-time";

/** A URL, its date (YYYY-MM-DD, Romania time) as the table shows it, and its candidate's category. */
export type ExportUrlEntry = { url: string; date: string; category?: string | null };

/** The same job reached by a slightly different link counts once: case, "www.", the #fragment and a trailing slash are ignored. */
function urlKey(url: string): string {
  try {
    const parsed = new URL(url.trim());
    const path = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.host.toLowerCase().replace(/^www\./, "")}${path}${parsed.search}`;
  } catch {
    return url.trim().toLowerCase();
  }
}

/** Unique URLs dated on one day, in the order the table lists them. */
export function uniqueUrlsOn(entries: ExportUrlEntry[], day: string): string[] {
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const entry of entries) {
    if (entry.date !== day || !entry.url.trim()) continue;
    const key = urlKey(entry.url);
    if (seen.has(key)) continue;
    seen.add(key);
    urls.push(entry.url.trim());
  }
  return urls;
}

const NO_CATEGORY = "No category";

/**
 * (2026-12-03, the Manager: one file, a list per category) The day's URLs grouped by their candidate's
 * category, categories by name ("No category" last): a "Name (count)" line, its URLs, then an empty line.
 * A URL whose job went to candidates of two categories is listed under both; within a category, once.
 */
export function urlsByCategoryText(entries: ExportUrlEntry[], day: string): { text: string; urls: number; categories: number } {
  const byCategory = new Map<string, ExportUrlEntry[]>();
  for (const entry of entries) {
    const name = entry.category?.trim() || NO_CATEGORY;
    byCategory.set(name, [...(byCategory.get(name) ?? []), entry]);
  }
  const groups = [...byCategory]
    .map(([name, list]) => ({ name, urls: uniqueUrlsOn(list, day) }))
    .filter((group) => group.urls.length > 0)
    .sort((a, b) => (a.name === NO_CATEGORY ? 1 : b.name === NO_CATEGORY ? -1 : a.name.localeCompare(b.name)));
  const text = groups.map((group) => [`${group.name} (${group.urls.length})`, ...group.urls].join("\r\n")).join("\r\n\r\n");
  return { text: groups.length ? `${text}\r\n` : "", urls: uniqueUrlsOn(entries, day).length, categories: groups.length };
}

type Outcome = { tone: "done" | "empty" | "error"; text: string };

// One click saves one .txt file with the URLs added today (Romania time) on both the Jobs and Bids
// pages, listed per category (2026-12-03). The same button sits on both pages.
// "Today" is read at the click, so a page left open past midnight exports the new day.
export function ExportUrlsButton() {
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  // The result line hides itself after a few seconds.
  useEffect(() => {
    if (!outcome) return;
    const timer = window.setTimeout(() => setOutcome(null), 5000);
    return () => window.clearTimeout(timer);
  }, [outcome]);

  async function exportToday() {
    const day = romaniaClock().day;
    setBusy(true);
    setOutcome(null);
    try {
      const file = urlsByCategoryText(await urlsAddedOnDayAction(day), day);
      if (file.urls === 0) {
        setOutcome({ tone: "empty", text: "No job or bid URLs were added today." });
        return;
      }
      const blob = new Blob([file.text], { type: "text/plain;charset=utf-8" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `jobs-and-bids-urls_${day}.txt`;
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(link.href);
      setOutcome({ tone: "done", text: `Saved ${file.urls} unique URL${file.urls === 1 ? "" : "s"} in ${file.categories} categor${file.categories === 1 ? "y" : "ies"}.` });
    } catch {
      setOutcome({ tone: "error", text: "The URLs could not be loaded. Try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-2 sm:ml-auto">
      {outcome ? (
        <span
          className={`text-xs ${outcome.tone === "error" ? "text-danger-text" : outcome.tone === "empty" ? "text-fg-muted" : "text-success-text"}`}
          role={outcome.tone === "error" ? "alert" : "status"}
        >
          {outcome.text}
        </span>
      ) : null}
      <button
        className="inline-flex h-9 items-center gap-2 rounded-control border border-line bg-card px-3 text-xs font-semibold text-fg-soft shadow-sm transition-colors hover:border-primary-ring hover:text-primary-text disabled:cursor-wait disabled:opacity-70"
        disabled={busy}
        onClick={exportToday}
        title="Download one .txt file with today's job and bid URLs (Romania time), listed per category"
        type="button"
      >
        {busy ? <LoadingIcon className="size-4" /> : <Download aria-hidden="true" className="size-4" />}
        {busy ? "Exporting…" : "Export today's URLs"}
      </button>
    </div>
  );
}
