"use client";

// The profile's Country as a picker with flags (2026-12-05): the box shows the chosen flag and name,
// the list has a search box and only the countries with a drawn flag, A–Z.
// The saved value is still the country's English name, as the free-text box saved before.
import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search, X } from "lucide-react";
import { cn } from "@/app/ui/cn";
import { CountryFlag, DRAWN_FLAG_CODES } from "@/app/users/country-flag";
import { countryCodeOf, countryOptions } from "@/server/users/country-code";

type Option = { code: string; name: string };

export function CountrySelect({
  id,
  name,
  label,
  defaultValue,
}: {
  id: string;
  name: string;
  label: string;
  defaultValue: string;
}) {
  const [value, setValue] = useState(defaultValue.trim());
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);

  // Only countries with a drawn flag (2026-12-05: no two-letter code chips in the list), A–Z.
  const all = useMemo<Option[]>(
    () => (open ? countryOptions().filter((option) => DRAWN_FLAG_CODES.includes(option.code)) : []),
    [open],
  );
  const code = countryCodeOf(value);

  const needle = query.trim().toLowerCase();
  const groups = useMemo(() => {
    const found = needle
      ? all.filter((option) => option.name.toLowerCase().includes(needle) || option.code.toLowerCase() === needle)
      : all;
    return [{ title: "", options: found }];
  }, [all, needle]);
  const flat = groups.flatMap((group) => group.options);

  // Closes on a click outside.
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  // Keeps the highlighted country in view.
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  function openList() {
    setQuery("");
    setOpen(true);
    setActive(0);
  }

  function choose(option: Option | null) {
    setValue(option?.name ?? "");
    setOpen(false);
    button.current?.focus();
  }

  let index = -1;
  return (
    <div className="relative" ref={root}>
      <label className="mb-2 block text-xs font-semibold text-slate-700" htmlFor={id}>
        {label}
      </label>
      {/* The value the form saves; also what "Copy profile" reads (it reads labelled inputs). */}
      <input
        aria-hidden="true"
        className="sr-only"
        id={id}
        name={name}
        onFocus={() => button.current?.focus()}
        readOnly
        tabIndex={-1}
        type="text"
        value={value}
      />
      <button
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={`${label}: ${value || "not chosen"}`}
        className="flex h-10 w-full items-center gap-2 rounded-lg border border-slate-200 px-3 text-left text-xs outline-none transition focus:border-indigo-400 focus:ring-4 focus:ring-indigo-100 disabled:cursor-default disabled:opacity-70"
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={(event) => {
          if (!open && (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ")) {
            event.preventDefault();
            openList();
          }
        }}
        ref={button}
        type="button"
      >
        {value ? (
          <>
            <CountryFlag code={code} name={value} />
            <span className="min-w-0 flex-1 truncate font-medium text-fg">{value}</span>
          </>
        ) : (
          <span className="flex-1 text-fg-faint">Choose a country</span>
        )}
        <ChevronDown aria-hidden="true" className={cn("size-4 shrink-0 text-fg-faint transition-transform", open && "rotate-180")} />
      </button>

      {open ? (
        // data-changes-form: a pick counts as a change, so Cancel asks before leaving.
        <div className="absolute inset-x-0 top-full z-40 mt-1 overflow-hidden rounded-lg border border-line bg-card shadow-xl" data-changes-form>
          <div className="relative border-b border-line p-2">
            <Search aria-hidden="true" className="pointer-events-none absolute left-4 top-1/2 size-3.5 -translate-y-1/2 text-fg-faint" />
            <input
              aria-label="Search countries"
              autoFocus
              className="h-8 w-full rounded-md border border-line bg-subtle pl-7 pr-2 text-xs text-fg outline-none focus:border-primary-ring"
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(0);
              }}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setActive((current) => Math.min(current + 1, flat.length - 1));
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setActive((current) => Math.max(current - 1, 0));
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  if (flat[active]) choose(flat[active]);
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  setOpen(false);
                  button.current?.focus();
                }
              }}
              placeholder="Search country"
              type="text"
              value={query}
            />
          </div>
          <ul className="max-h-72 overflow-y-auto py-1" ref={list} role="listbox">
            {value ? (
              <li>
                <button
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-fg-muted hover:bg-line-soft"
                  onClick={() => choose(null)}
                  type="button"
                >
                  <X aria-hidden="true" className="size-3.5" />
                  Clear country
                </button>
              </li>
            ) : null}
            {flat.length === 0 ? <li className="px-3 py-3 text-xs text-fg-faint">No country matches</li> : null}
            {groups.map((group) =>
              group.options.length ? (
                <li key={group.title || "found"}>
                  {group.title ? (
                    <p className="px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider text-fg-faint">{group.title}</p>
                  ) : null}
                  <ul>
                    {group.options.map((option) => {
                      index += 1;
                      const at = index;
                      const selected = option.code === code;
                      return (
                        <li
                          aria-selected={selected}
                          className={cn(
                            "flex cursor-pointer items-center gap-2.5 px-3 py-1.5 text-xs",
                            at === active ? "bg-primary-soft text-fg" : "text-fg-soft hover:bg-line-soft",
                          )}
                          data-index={at}
                          key={`${group.title}-${option.code}`}
                          onClick={() => choose(option)}
                          onMouseEnter={() => setActive(at)}
                          role="option"
                        >
                          <CountryFlag code={option.code} name={option.name} />
                          <span className="min-w-0 flex-1 truncate">{option.name}</span>
                          {selected ? <Check aria-hidden="true" className="size-3.5 text-primary-text" /> : null}
                        </li>
                      );
                    })}
                  </ul>
                </li>
              ) : null,
            )}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
