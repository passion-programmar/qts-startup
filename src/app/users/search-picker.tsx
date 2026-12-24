"use client";

// A box that opens a searchable list (the profile's Country, City and Province pickers). The value
// lives in a read-only labelled input, so the form saves it and "Copy profile" reads it.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, Plus, Search, X } from "lucide-react";
import { cn } from "@/app/ui/cn";

export type PickerOption = { key: string; label: string; hint?: string; icon?: ReactNode };

/** Text for comparing: no accents (ş, ș and s are one letter), lower case, single spaces. */
export function foldText(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

export function SearchPicker({
  id,
  name,
  label,
  value,
  valueIcon,
  options,
  selectedKey,
  onPick,
  onClear,
  onCustom,
  placeholder,
  searchLabel,
  disabled = false,
  disabledText,
}: {
  id: string;
  name: string;
  label: string;
  value: string;
  valueIcon?: ReactNode;
  /** Built only while the list is open. */
  options: () => PickerOption[];
  selectedKey: string | null;
  onPick: (key: string) => void;
  onClear: () => void;
  /** When given, typed text that matches nothing can be used as the value. */
  onCustom?: (text: string) => void;
  placeholder: string;
  searchLabel: string;
  disabled?: boolean;
  disabledText?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);

  const all = open ? options() : [];
  const needle = foldText(query);
  const found = needle
    ? all.filter((option) => foldText(option.label).includes(needle) || (option.hint ? foldText(option.hint).includes(needle) : false))
    : all;
  const typed = query.trim();
  const showCustom = Boolean(onCustom && typed && !all.some((option) => foldText(option.label) === needle));
  const rows = found.length + (showCustom ? 1 : 0);

  // Closes on a click outside.
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  // Keeps the highlighted row in view.
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  function openList() {
    if (disabled) return;
    setQuery("");
    setOpen(true);
    setActive(0);
  }

  function close() {
    setOpen(false);
    button.current?.focus();
  }

  function chooseRow(index: number) {
    if (index < found.length) onPick(found[index].key);
    else if (showCustom) onCustom?.(typed);
    close();
  }

  return (
    <div className="relative" ref={root}>
      <label className="mb-2 block text-xs font-semibold text-slate-700" htmlFor={id}>
        {label}
      </label>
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
        className="flex h-10 w-full items-center gap-2 rounded-lg border border-slate-200 px-3 text-left text-xs outline-none transition focus:border-indigo-400 focus:ring-4 focus:ring-indigo-100 disabled:cursor-not-allowed disabled:opacity-60"
        disabled={disabled}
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
            {valueIcon}
            <span className="min-w-0 flex-1 truncate font-medium text-fg">{value}</span>
          </>
        ) : (
          <span className="flex-1 truncate text-fg-faint">{disabled && disabledText ? disabledText : placeholder}</span>
        )}
        <ChevronDown aria-hidden="true" className={cn("size-4 shrink-0 text-fg-faint transition-transform", open && "rotate-180")} />
      </button>

      {open ? (
        // data-changes-form: a pick counts as a change, so Cancel asks before leaving.
        <div className="absolute inset-x-0 top-full z-40 mt-1 overflow-hidden rounded-lg border border-line bg-card shadow-xl" data-changes-form>
          <div className="relative border-b border-line p-2">
            <Search aria-hidden="true" className="pointer-events-none absolute left-4 top-1/2 size-3.5 -translate-y-1/2 text-fg-faint" />
            <input
              aria-label={searchLabel}
              autoFocus
              className="h-8 w-full rounded-md border border-line bg-subtle pl-7 pr-2 text-xs text-fg outline-none focus:border-primary-ring"
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(0);
              }}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setActive((current) => Math.min(current + 1, rows - 1));
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setActive((current) => Math.max(current - 1, 0));
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  if (active < rows) chooseRow(active);
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  close();
                }
              }}
              placeholder={searchLabel}
              type="text"
              value={query}
            />
          </div>
          <ul className="max-h-72 overflow-y-auto py-1" ref={list} role="listbox">
            {value ? (
              <li>
                <button
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-fg-muted hover:bg-line-soft"
                  onClick={() => {
                    onClear();
                    close();
                  }}
                  type="button"
                >
                  <X aria-hidden="true" className="size-3.5" />
                  Clear {label.toLowerCase()}
                </button>
              </li>
            ) : null}
            {rows === 0 ? <li className="px-3 py-3 text-xs text-fg-faint">Nothing matches</li> : null}
            {found.map((option, at) => {
              const selected = option.key === selectedKey;
              return (
                <li
                  aria-selected={selected}
                  className={cn(
                    "flex cursor-pointer items-center gap-2.5 px-3 py-1.5 text-xs",
                    at === active ? "bg-primary-soft text-fg" : "text-fg-soft hover:bg-line-soft",
                  )}
                  data-index={at}
                  key={option.key}
                  onClick={() => chooseRow(at)}
                  onMouseEnter={() => setActive(at)}
                  role="option"
                >
                  {option.icon}
                  <span className="min-w-0 flex-1 truncate">{option.label}</span>
                  {option.hint ? <span className="shrink-0 truncate text-[11px] text-fg-faint">{option.hint}</span> : null}
                  {selected ? <Check aria-hidden="true" className="size-3.5 shrink-0 text-primary-text" /> : null}
                </li>
              );
            })}
            {showCustom ? (
              <li
                aria-selected={false}
                className={cn(
                  "flex cursor-pointer items-center gap-2.5 border-t border-line px-3 py-1.5 text-xs",
                  found.length === active ? "bg-primary-soft text-fg" : "text-fg-soft hover:bg-line-soft",
                )}
                data-index={found.length}
                onClick={() => chooseRow(found.length)}
                onMouseEnter={() => setActive(found.length)}
                role="option"
              >
                <Plus aria-hidden="true" className="size-3.5" />
                <span className="min-w-0 flex-1 truncate">Use “{typed}”</span>
              </li>
            ) : null}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
