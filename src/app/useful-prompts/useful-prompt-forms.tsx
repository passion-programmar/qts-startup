"use client";

import {
  Check,
  Copy,
  FileText,
  FolderInput,
  GripVertical,
  History,
  LayoutGrid,
  Layers,
  List,
  MoreHorizontal,
  NotebookPen,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Star,
  StickyNote,
  Trash2,
  X,
} from "lucide-react";
import { useActionState, useEffect, useId, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { LoadingIcon } from "@/app/components/loading-icon";
import type { PromptActionState } from "@/app/settings/actions";
import { Badge } from "@/app/ui/badge";
import { Button } from "@/app/ui/button";
import { cn } from "@/app/ui/cn";
import { ConfirmDialog } from "@/app/ui/confirm-dialog";
import { EmptyState } from "@/app/ui/feedback";
import { Field, Input, Select, Textarea } from "@/app/ui/field";
import { Menu, MenuItem } from "@/app/ui/menu";
import {
  deleteUsefulPromptAction,
  deleteUsefulPromptCategoryAction,
  bulkUsefulPromptsAction,
  restoreUsefulPromptAction,
  saveUsefulPromptAction,
  saveUsefulPromptCategoryAction,
  updateUsefulPromptSettingsAction,
} from "@/app/useful-prompts/actions";
import {
  USEFUL_PROMPT_CATEGORY_COLORS,
  USEFUL_PROMPT_CATEGORY_NAME_MAX,
  USEFUL_PROMPT_CONTENT_MAX,
  USEFUL_PROMPT_TITLE_MAX,
  type UsefulPrompt,
  type UsefulPromptCategory,
  type UsefulPromptKind,
  type UsefulPromptVersion,
} from "@/server/useful-prompts/useful-prompt-values";

// The Useful prompts page (2026-12-10): the Manager's own categories on the left; prompt and note
// cards on the right with a two-line preview, Copy, Edit, a pin and a ⋯ menu to move them.

const initialState: PromptActionState = { error: null, success: null };
type Selected = "all" | "none" | string;
type KindFilter = "all" | UsefulPromptKind;
type Notice = { tone: "success" | "error"; text: string } | null;
type View = "cards" | "list";
// The category, Prompts/Notes switch and view the page reopens with (this browser only).
const VIEW_STORAGE_KEY = "qts.usefulPrompts.view.v1";
// Drop targets: a category id, or null for Uncategorised.
type DropProps = { dragging: boolean; onDropTo: (categoryId: string | null) => void };

/** A saved time in the viewer's own time zone. */
export function SavedAt({ value }: { value: string }) {
  return (
    <time dateTime={value} suppressHydrationWarning>
      {new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
    </time>
  );
}

export function UsefulPromptsLibrary({ prompts, categories }: { prompts: UsefulPrompt[]; categories: UsefulPromptCategory[] }) {
  const [selected, setSelected] = useState<Selected>("all");
  const [kind, setKind] = useState<KindFilter>("all");
  const [view, setView] = useState<View>("cards");
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [chosen, setChosen] = useState<Set<string>>(() => new Set());
  const [dragKeys, setDragKeys] = useState<string[] | null>(null);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [bulkPending, startBulk] = useTransition();

  // Read the remembered view once, after the first render (the server cannot see localStorage).
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      try {
        const saved = JSON.parse(localStorage.getItem(VIEW_STORAGE_KEY) ?? "null") as { selected?: unknown; kind?: unknown; view?: unknown } | null;
        if (saved) {
          if (typeof saved.selected === "string") setSelected(saved.selected);
          if (saved.kind === "all" || saved.kind === "prompt" || saved.kind === "note") setKind(saved.kind);
          if (saved.view === "cards" || saved.view === "list") setView(saved.view);
        }
      } catch {
        // A broken saved value just means the default view.
      }
      setLoaded(true);
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  useEffect(() => {
    if (!loaded) return;
    try {
      localStorage.setItem(VIEW_STORAGE_KEY, JSON.stringify({ selected, kind, view }));
    } catch {
      // Storage full or blocked: the view is simply not remembered.
    }
  }, [loaded, selected, kind, view]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  // A deleted category falls back to All.
  const current: Selected = selected === "all" || selected === "none" || categories.some((category) => category.id === selected) ? selected : "all";
  const categoryById = useMemo(() => new Map(categories.map((category) => [category.id, category])), [categories]);

  const ofKind = useMemo(() => prompts.filter((prompt) => kind === "all" || prompt.kind === kind), [prompts, kind]);
  const counts = useMemo(() => {
    const byCategory = new Map<string, number>();
    let none = 0;
    for (const prompt of ofKind) {
      if (prompt.categoryId && categoryById.has(prompt.categoryId)) byCategory.set(prompt.categoryId, (byCategory.get(prompt.categoryId) ?? 0) + 1);
      else none += 1;
    }
    return { all: ofKind.length, none, byCategory };
  }, [ofKind, categoryById]);

  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return ofKind
      .filter((prompt) => {
        if (current === "none") return !prompt.categoryId || !categoryById.has(prompt.categoryId);
        if (current !== "all") return prompt.categoryId === current;
        return true;
      })
      .filter((prompt) => {
        if (!words.length) return true;
        const text = `${prompt.title}\n${prompt.content}`.toLowerCase();
        return words.every((word) => text.includes(word));
      })
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt));
  }, [ofKind, current, query, categoryById]);

  // Only items that still exist count as selected (a deleted one drops out by itself).
  const chosenKeys = useMemo(() => {
    const existing = new Set(prompts.map((prompt) => prompt.promptKey));
    return [...chosen].filter((key) => existing.has(key));
  }, [chosen, prompts]);
  const allShownChosen = shown.length > 0 && shown.every((prompt) => chosen.has(prompt.promptKey));

  const toggleChosen = (promptKey: string) =>
    setChosen((previous) => {
      const next = new Set(previous);
      if (next.has(promptKey)) next.delete(promptKey);
      else next.add(promptKey);
      return next;
    });
  const chooseAllShown = () =>
    setChosen((previous) => {
      const next = new Set(previous);
      if (allShownChosen) for (const prompt of shown) next.delete(prompt.promptKey);
      else for (const prompt of shown) next.add(prompt.promptKey);
      return next;
    });

  const categoryLabel = (categoryId: string | null) => (categoryId ? categoryById.get(categoryId)?.name ?? "the category" : "Uncategorised");
  const runBulk = (keys: string[], change: { categoryId?: string | null; kind?: UsefulPromptKind } | "delete", done: string) =>
    startBulk(async () => {
      const result = await bulkUsefulPromptsAction(keys, change);
      if (result.error) {
        setNotice({ tone: "error", text: result.error });
        return;
      }
      setNotice({ tone: "success", text: done });
      if (change === "delete") setChosen(new Set());
    });
  const plural = (count: number) => (count === 1 ? "1 item" : `${count} items`);
  const moveTo = (keys: string[], categoryId: string | null) => runBulk(keys, { categoryId }, `Moved ${plural(keys.length)} to ${categoryLabel(categoryId)}.`);

  const newCategoryId = current !== "all" && current !== "none" ? current : null;
  const newKind: UsefulPromptKind = kind === "note" ? "note" : "prompt";

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 sm:max-w-md">
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-faint" />
          <Input aria-label="Search title or text" className="pl-9" onChange={(event) => setQuery(event.target.value)} placeholder="Search title or text…" type="search" value={query} />
        </div>
        <KindSwitch onChange={setKind} value={kind} />
        <ViewSwitch onChange={setView} value={view} />
        <Button className="ml-auto" icon={<Plus className="size-4" />} onClick={() => { setAdding(true); setEditingKey(null); }}>
          New
        </Button>
      </div>

      {notice ? (
        <p
          className={cn(
            "rounded-lg px-3 py-2 text-xs ring-1 ring-inset",
            notice.tone === "error" ? "bg-danger-soft text-danger-text ring-danger-ring" : "bg-success-soft text-success-text ring-success-ring",
          )}
          role={notice.tone === "error" ? "alert" : "status"}
        >
          {notice.text}
        </p>
      ) : null}

      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[15rem_minmax(0,1fr)]">
        <CategoryList
          categories={categories}
          counts={counts}
          dragging={dragKeys !== null}
          onDropTo={(categoryId) => { if (dragKeys?.length) moveTo(dragKeys, categoryId); setDragKeys(null); }}
          onNotice={setNotice}
          onSelect={setSelected}
          selected={current}
        />

        <section aria-label="Prompts and notes" className={cn("min-w-0", view === "list" ? "space-y-1.5" : "space-y-3")}>
          {shown.length ? (
            <div
              className={cn(
                "flex min-h-10 flex-wrap items-center gap-2 rounded-xl px-2 py-1.5",
                chosenKeys.length ? "sticky top-20 z-10 border border-primary-ring bg-card shadow-md" : "",
              )}
            >
              <label className="flex cursor-pointer items-center gap-2 px-1 text-xs font-semibold text-fg-soft">
                <input
                  aria-label={allShownChosen ? "Unselect all shown" : "Select all shown"}
                  checked={allShownChosen}
                  className="size-4 cursor-pointer accent-[var(--color-primary)]"
                  onChange={chooseAllShown}
                  type="checkbox"
                />
                {chosenKeys.length ? `${chosenKeys.length} selected` : `Select all (${shown.length})`}
              </label>
              {chosenKeys.length ? (
                <>
                  <Menu
                    label="Move selected to"
                    trigger={<><FolderInput aria-hidden="true" className="size-3.5" />Move to</>}
                    triggerClassName="inline-flex h-8 items-center gap-1.5 rounded-control border border-line bg-card px-3 text-xs font-semibold text-fg-soft shadow-sm hover:bg-subtle"
                  >
                    {categories.map((option) => (
                      <MenuItem icon={<ColorDot color={option.color} />} key={option.id} onSelect={() => moveTo(chosenKeys, option.id)}>{option.name}</MenuItem>
                    ))}
                    <MenuItem icon={<ColorDot className="ring-1 ring-fg-faint" color="transparent" />} onSelect={() => moveTo(chosenKeys, null)}>Uncategorised</MenuItem>
                  </Menu>
                  <Button disabled={bulkPending} icon={<FileText className="size-3.5" />} onClick={() => runBulk(chosenKeys, { kind: "prompt" }, `Marked ${plural(chosenKeys.length)} as Prompt.`)} size="sm" variant="secondary">
                    Prompt
                  </Button>
                  <Button disabled={bulkPending} icon={<StickyNote className="size-3.5" />} onClick={() => runBulk(chosenKeys, { kind: "note" }, `Marked ${plural(chosenKeys.length)} as Note.`)} size="sm" variant="secondary">
                    Note
                  </Button>
                  <Button disabled={bulkPending} icon={<Trash2 className="size-3.5" />} onClick={() => setConfirmBulkDelete(true)} size="sm" variant="dangerSoft">
                    Delete
                  </Button>
                  {bulkPending ? <LoadingIcon className="size-4 text-fg-muted" /> : null}
                  <Button className="ml-auto" icon={<X className="size-3.5" />} onClick={() => setChosen(new Set())} size="sm" variant="ghost">
                    Clear
                  </Button>
                </>
              ) : (
                <span className="text-[11px] text-fg-faint">Tip: drag a card onto a category to move it.</span>
              )}
            </div>
          ) : null}

          {adding ? (
            <div className="rounded-xl border border-primary-ring bg-card p-4 shadow-sm">
              <PromptForm
                categories={categories}
                defaultCategoryId={newCategoryId}
                defaultKind={newKind}
                onCancel={() => setAdding(false)}
                onSaved={(text) => { setAdding(false); setNotice({ tone: "success", text }); }}
              />
            </div>
          ) : null}

          {shown.map((prompt) => (
            <PromptCard
              categories={categories}
              category={prompt.categoryId ? categoryById.get(prompt.categoryId) ?? null : null}
              chosen={chosen.has(prompt.promptKey)}
              compact={view === "list"}
              editing={editingKey === prompt.promptKey}
              key={prompt.promptKey}
              onChoose={() => toggleChosen(prompt.promptKey)}
              onDragEnd={() => setDragKeys(null)}
              onDragStart={() => setDragKeys(chosen.has(prompt.promptKey) ? chosenKeys : [prompt.promptKey])}
              onEdit={(open) => { setEditingKey(open ? prompt.promptKey : null); if (open) setAdding(false); }}
              onNotice={setNotice}
              prompt={prompt}
            />
          ))}

          {!shown.length && !adding ? (
            <div className="rounded-xl border border-dashed border-line bg-card">
              <EmptyState
                action={<Button icon={<Plus className="size-4" />} onClick={() => setAdding(true)} size="sm" variant="soft">New</Button>}
                icon={<NotebookPen />}
                title={query ? "Nothing matches the search." : prompts.length ? "Nothing here yet." : "No prompts or notes yet."}
              />
            </div>
          ) : null}
        </section>
      </div>

      <ConfirmModal
        confirmLabel={`Delete ${plural(chosenKeys.length)}`}
        description={<>Delete the {plural(chosenKeys.length)} selected, with all their versions? This cannot be undone.</>}
        onClose={() => setConfirmBulkDelete(false)}
        onConfirm={() => runBulk(chosenKeys, "delete", `Deleted ${plural(chosenKeys.length)}.`)}
        open={confirmBulkDelete}
        title="Delete the selected items?"
      />
    </div>
  );
}

function ViewSwitch({ value, onChange }: { value: View; onChange: (value: View) => void }) {
  return (
    <div aria-label="View" className="inline-flex rounded-control border border-line bg-card p-0.5 shadow-sm" role="radiogroup">
      {([["cards", "Cards", LayoutGrid], ["list", "List", List]] as const).map(([option, label, Icon]) => (
        <button
          aria-checked={value === option}
          aria-label={label}
          className={cn(
            "flex h-8 w-9 items-center justify-center rounded-[calc(var(--radius-control,0.5rem)-2px)] transition-colors",
            value === option ? "bg-primary text-white" : "text-fg-muted hover:bg-line-soft hover:text-fg",
          )}
          key={option}
          onClick={() => onChange(option)}
          role="radio"
          title={label}
          type="button"
        >
          <Icon aria-hidden="true" className="size-4" />
        </button>
      ))}
    </div>
  );
}

function KindSwitch({ value, onChange }: { value: KindFilter; onChange: (value: KindFilter) => void }) {
  const options: { value: KindFilter; label: string }[] = [
    { value: "all", label: "All" },
    { value: "prompt", label: "Prompts" },
    { value: "note", label: "Notes" },
  ];
  return (
    <div aria-label="Show" className="inline-flex rounded-control border border-line bg-card p-0.5 shadow-sm" role="radiogroup">
      {options.map((option) => (
        <button
          aria-checked={value === option.value}
          className={cn(
            "h-8 rounded-[calc(var(--radius-control,0.5rem)-2px)] px-3 text-xs font-semibold transition-colors",
            value === option.value ? "bg-primary text-white" : "text-fg-muted hover:bg-line-soft hover:text-fg",
          )}
          key={option.value}
          onClick={() => onChange(option.value)}
          role="radio"
          type="button"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function ColorDot({ color, className }: { color: string; className?: string }) {
  return <span aria-hidden="true" className={cn("inline-block size-2.5 shrink-0 rounded-full", className)} style={{ backgroundColor: color }} />;
}

function CategoryList({
  categories,
  counts,
  selected,
  onSelect,
  onNotice,
  dragging,
  onDropTo,
}: {
  categories: UsefulPromptCategory[];
  counts: { all: number; none: number; byCategory: Map<string, number> };
  selected: Selected;
  onSelect: (value: Selected) => void;
  onNotice: (notice: Notice) => void;
} & DropProps) {
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [deleting, setDeleting] = useState<UsefulPromptCategory | null>(null);
  const [pending, startTransition] = useTransition();
  const remove = (category: UsefulPromptCategory) =>
    startTransition(async () => {
      const result = await deleteUsefulPromptCategoryAction(category.id);
      onNotice(result.error
        ? { tone: "error", text: result.error }
        : { tone: "success", text: `Category “${category.name}” deleted. Its items are now Uncategorised.` });
      if (!result.error && selected === category.id) onSelect("all");
    });

  return (
    <nav aria-label="Categories" className="min-w-0 rounded-xl border border-line bg-card p-2 shadow-sm lg:sticky lg:top-24">
      <p className="px-2 pb-1.5 pt-1 text-[11px] font-semibold uppercase tracking-wide text-fg-faint">Categories</p>
      <ul className="space-y-0.5">
        <CategoryRow active={selected === "all"} count={counts.all} icon={<Layers aria-hidden="true" className="size-3.5 text-fg-muted" />} label="All" onSelect={() => onSelect("all")} />
        {categories.map((category) =>
          editing === category.id ? (
            <li key={category.id}>
              <CategoryEditor category={category} onDone={(notice) => { setEditing(null); if (notice) onNotice(notice); }} />
            </li>
          ) : (
            <CategoryRow
              active={selected === category.id}
              count={counts.byCategory.get(category.id) ?? 0}
              icon={<ColorDot color={category.color} />}
              key={category.id}
              label={category.name}
              drop={{ dragging, onDrop: () => onDropTo(category.id) }}
              onDelete={() => setDeleting(category)}
              onEdit={() => setEditing(category.id)}
              onSelect={() => onSelect(category.id)}
            />
          ),
        )}
        {categories.length > 0 || counts.none > 0 ? (
          <CategoryRow active={selected === "none"} count={counts.none} icon={<ColorDot className="bg-transparent ring-1 ring-fg-faint" color="transparent" />} drop={{ dragging, onDrop: () => onDropTo(null) }} label="Uncategorised" muted onSelect={() => onSelect("none")} />
        ) : null}
      </ul>
      <div className="mt-2 border-t border-line pt-2">
        {editing === "new" ? (
          <CategoryEditor onDone={(notice) => { setEditing(null); if (notice) onNotice(notice); }} />
        ) : (
          <button
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-xs font-semibold text-primary-text hover:bg-primary-soft"
            onClick={() => setEditing("new")}
            type="button"
          >
            <Plus aria-hidden="true" className="size-3.5" />
            New category
          </button>
        )}
      </div>
      <ConfirmModal
        confirmLabel={pending ? "Deleting..." : "Delete category"}
        description={<>Delete “{deleting?.name}”? Its prompts and notes stay and move to Uncategorised.</>}
        onClose={() => setDeleting(null)}
        onConfirm={() => { if (deleting) remove(deleting); }}
        open={deleting !== null}
        title="Delete this category?"
      />
    </nav>
  );
}

function CategoryRow({
  label,
  icon,
  count,
  active,
  muted = false,
  onSelect,
  onEdit,
  onDelete,
  drop,
}: {
  label: string;
  icon: ReactNode;
  count: number;
  active: boolean;
  muted?: boolean;
  onSelect: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
  // A place cards can be dropped on (every category and Uncategorised, not All).
  drop?: { dragging: boolean; onDrop: () => void };
}) {
  const [over, setOver] = useState(false);
  return (
    <li
      className="group/category relative"
      onDragLeave={drop ? () => setOver(false) : undefined}
      onDragOver={drop ? (event) => { event.preventDefault(); event.dataTransfer.dropEffect = "move"; if (!over) setOver(true); } : undefined}
      onDrop={drop ? (event) => { event.preventDefault(); setOver(false); drop.onDrop(); } : undefined}
    >
      <button
        aria-current={active ? "true" : undefined}
        className={cn(
          "flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm transition-colors",
          active ? "bg-primary-soft font-semibold text-primary-text" : cn("hover:bg-line-soft", muted ? "text-fg-muted" : "text-fg-soft"),
          onEdit && "pr-14",
          drop?.dragging && "outline-1 outline-dashed outline-primary-ring",
          over && "bg-primary-soft text-primary-text outline-2 outline-solid outline-primary",
        )}
        onClick={onSelect}
        type="button"
      >
        <span className="flex size-4 shrink-0 items-center justify-center">{icon}</span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
      </button>
      <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[11px] font-semibold tabular-nums text-fg-faint">{count}</span>
      {onEdit && onDelete ? (
        <span className="absolute right-6 top-1/2 -translate-y-1/2">
          <Menu
            align="end"
            label={`Category ${label}`}
            title="Edit or delete"
            trigger={<MoreHorizontal aria-hidden="true" className="size-3.5" />}
            triggerClassName="flex size-6 items-center justify-center rounded-md text-fg-faint transition hover:bg-card hover:text-fg"
          >
            <MenuItem icon={<Pencil className="size-4" />} onSelect={onEdit}>Rename / colour</MenuItem>
            <MenuItem focusTrigger={false} icon={<Trash2 className="size-4" />} onSelect={onDelete} tone="danger">Delete</MenuItem>
          </Menu>
        </span>
      ) : null}
    </li>
  );
}

// Adds a category, or renames / recolours / deletes one.
function CategoryEditor({ category, onDone }: { category?: UsefulPromptCategory; onDone: (notice: Notice) => void }) {
  const [name, setName] = useState(category?.name ?? "");
  const [color, setColor] = useState<string>(category?.color ?? USEFUL_PROMPT_CATEGORY_COLORS[0]);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const save = () =>
    startTransition(async () => {
      const result = await saveUsefulPromptCategoryAction(category?.id ?? null, { name, color });
      if (result.error) setError(result.error);
      else onDone({ tone: "success", text: result.success ?? "Saved." });
    });
  const remove = () =>
    startTransition(async () => {
      if (!category) return;
      const result = await deleteUsefulPromptCategoryAction(category.id);
      if (result.error) setError(result.error);
      else onDone({ tone: "success", text: "Category deleted. Its items are now Uncategorised." });
    });

  return (
    <form
      className="space-y-2 rounded-lg border border-line bg-subtle p-2"
      onKeyDown={(event) => { if (event.key === "Escape") onDone(null); }}
      onSubmit={(event) => { event.preventDefault(); save(); }}
    >
      <Input
        aria-label="Category name"
        autoFocus
        className="h-8 text-xs"
        maxLength={USEFUL_PROMPT_CATEGORY_NAME_MAX}
        onChange={(event) => setName(event.target.value)}
        placeholder="Category name"
        value={name}
      />
      <div aria-label="Colour" className="flex flex-wrap gap-1.5" role="radiogroup">
        {USEFUL_PROMPT_CATEGORY_COLORS.map((option) => (
          <button
            aria-checked={color === option}
            aria-label={option}
            className={cn("size-5 rounded-full ring-offset-2 ring-offset-card transition", color === option ? "ring-2 ring-fg" : "hover:scale-110")}
            key={option}
            onClick={() => setColor(option)}
            role="radio"
            style={{ backgroundColor: option }}
            type="button"
          />
        ))}
      </div>
      {error ? <p className="text-[11px] text-danger-text" role="alert">{error}</p> : null}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button loading={pending} size="sm" type="submit">{category ? "Save" : "Add"}</Button>
        <Button onClick={() => onDone(null)} size="sm" variant="ghost">Cancel</Button>
        {category ? (
          <span className="ml-auto">
            <ConfirmDialog
              confirmLabel="Delete category"
              description={<>Delete “{category.name}”? Its prompts and notes stay and move to Uncategorised.</>}
              disabled={pending}
              onConfirm={remove}
              title="Delete this category?"
              trigger={null}
              triggerIcon={<Trash2 className="size-3.5" />}
              triggerLabel="Delete category"
              triggerVariant="ghost"
            />
          </span>
        ) : null}
      </div>
    </form>
  );
}

function PromptCard({
  prompt,
  category,
  categories,
  editing,
  compact,
  chosen,
  onChoose,
  onDragStart,
  onDragEnd,
  onEdit,
  onNotice,
}: {
  prompt: UsefulPrompt;
  category: UsefulPromptCategory | null;
  categories: UsefulPromptCategory[];
  editing: boolean;
  // The List view: one line per item, no preview.
  compact: boolean;
  chosen: boolean;
  onChoose: () => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  onEdit: (open: boolean) => void;
  onNotice: (notice: Notice) => void;
}) {
  const [pending, startTransition] = useTransition();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [dragged, setDragged] = useState(false);
  const remove = () =>
    startTransition(async () => {
      const formData = new FormData();
      formData.set("promptKey", prompt.promptKey);
      const result = await deleteUsefulPromptAction(initialState, formData);
      onNotice(result.error ? { tone: "error", text: result.error } : { tone: "success", text: `“${prompt.title}” deleted.` });
    });
  const change = (update: { pinned?: boolean; categoryId?: string | null; kind?: UsefulPromptKind }) =>
    startTransition(async () => {
      const result = await updateUsefulPromptSettingsAction(prompt.promptKey, update);
      if (result.error) onNotice({ tone: "error", text: result.error });
    });
  const isNote = prompt.kind === "note";

  const categoryTag = category ? (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-fg-muted">
      <ColorDot className="size-2" color={category.color} />
      <span className="truncate">{category.name}</span>
    </span>
  ) : null;

  return (
    <article
      className={cn(
        "min-w-0 rounded-xl border bg-card shadow-sm transition-colors",
        editing ? "border-primary-ring" : chosen ? "border-primary-ring bg-primary-soft/40" : "border-line hover:border-slate-300 dark:hover:border-slate-600",
        pending && "opacity-70",
        dragged && "opacity-50",
      )}
      draggable={!editing}
      onDragEnd={() => { setDragged(false); onDragEnd(); }}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", prompt.title);
        setDragged(true);
        onDragStart();
      }}
    >
      <div className={cn("flex min-w-0 gap-2", compact ? "items-center px-2 py-1.5" : "items-start p-3 pl-2")}>
        <span
          aria-hidden="true"
          className={cn("flex w-4 shrink-0 cursor-grab justify-center text-fg-faint active:cursor-grabbing", !compact && "mt-2", editing && "invisible")}
          title="Drag onto a category to move"
        >
          <GripVertical className="size-4" />
        </span>
        <input
          aria-label={`Select ${prompt.title}`}
          checked={chosen}
          className={cn("size-4 shrink-0 cursor-pointer accent-[var(--color-primary)]", !compact && "mt-2")}
          onChange={onChoose}
          type="checkbox"
        />
        {!compact ? (
          <span
            aria-hidden="true"
            className={cn(
              "flex size-8 shrink-0 items-center justify-center rounded-lg",
              isNote ? "bg-warning-soft text-warning-text" : "bg-primary-soft text-primary-text",
            )}
          >
            {isNote ? <StickyNote className="size-4" /> : <FileText className="size-4" />}
          </span>
        ) : null}
        <div className="min-w-0 flex-1">
          {compact ? (
            <div className="flex min-w-0 items-center gap-2">
              <button className="min-w-0 truncate text-left text-sm font-medium text-fg hover:text-primary-text" onClick={() => onEdit(!editing)} title="Open to edit" type="button">
                {prompt.title}
              </button>
              <Badge className="hidden sm:inline-flex" tone={isNote ? "warning" : "primary"}>{isNote ? "Note" : "Prompt"}</Badge>
              <span className="hidden md:inline-flex">{categoryTag}</span>
              <span className="ml-auto hidden shrink-0 text-[11px] text-fg-faint lg:inline">
                <time dateTime={prompt.updatedAt} suppressHydrationWarning>{new Date(prompt.updatedAt).toLocaleDateString(undefined, { dateStyle: "medium" })}</time>
              </span>
            </div>
          ) : (
            <>
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <h2 className="min-w-0 truncate text-sm font-semibold text-fg">{prompt.title}</h2>
                <Badge tone={isNote ? "warning" : "primary"}>{isNote ? "Note" : "Prompt"}</Badge>
                {categoryTag}
              </div>
              {!editing ? (
                <button className="mt-1.5 block w-full text-left" onClick={() => onEdit(true)} title="Open to edit" type="button">
                  <span className="line-clamp-2 whitespace-pre-line break-words text-xs leading-5 text-fg-muted">{prompt.content}</span>
                </button>
              ) : null}
              <p className="mt-1.5 text-[11px] text-fg-faint">
                Updated <SavedAt value={prompt.updatedAt} /> · v{prompt.version}
              </p>
            </>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            aria-label={prompt.pinned ? "Unpin" : "Pin to the top"}
            aria-pressed={prompt.pinned}
            className={cn(
              "flex size-8 items-center justify-center rounded-lg transition-colors hover:bg-line-soft",
              prompt.pinned ? "text-amber-500" : "text-fg-faint hover:text-fg",
            )}
            disabled={pending}
            onClick={() => change({ pinned: !prompt.pinned })}
            title={prompt.pinned ? "Unpin" : "Pin to the top"}
            type="button"
          >
            <Star aria-hidden="true" className={cn("size-4", prompt.pinned && "fill-current")} />
          </button>
          <CopyPromptButton text={prompt.content} />
          {compact ? (
            <button
              aria-label={editing ? "Close" : "Edit"}
              className="flex size-8 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-line-soft hover:text-fg"
              onClick={() => onEdit(!editing)}
              title={editing ? "Close" : "Edit"}
              type="button"
            >
              {editing ? <X aria-hidden="true" className="size-4" /> : <Pencil aria-hidden="true" className="size-4" />}
            </button>
          ) : (
            <Button icon={editing ? <X className="size-3.5" /> : <Pencil className="size-3.5" />} onClick={() => onEdit(!editing)} size="sm" variant="secondary">
              {editing ? "Close" : "Edit"}
            </Button>
          )}
          <Menu
            align="end"
            label={`More for ${prompt.title}`}
            title="Move or change"
            trigger={<MoreHorizontal aria-hidden="true" className="size-4" />}
            triggerClassName="flex size-8 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-line-soft hover:text-fg"
          >
            <p className="flex items-center gap-1.5 px-2.5 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-fg-faint">
              <FolderInput aria-hidden="true" className="size-3" />
              Move to
            </p>
            {categories.map((option) => (
              <MenuItem checked={prompt.categoryId === option.id} icon={<ColorDot color={option.color} />} key={option.id} onSelect={() => change({ categoryId: option.id })}>
                {option.name}
              </MenuItem>
            ))}
            <MenuItem checked={!category} icon={<ColorDot className="ring-1 ring-fg-faint" color="transparent" />} onSelect={() => change({ categoryId: null })}>
              Uncategorised
            </MenuItem>
            <div className="my-1 border-t border-line" />
            <MenuItem icon={isNote ? <FileText className="size-4" /> : <StickyNote className="size-4" />} onSelect={() => change({ kind: isNote ? "prompt" : "note" })}>
              {isNote ? "Mark as prompt" : "Mark as note"}
            </MenuItem>
            <div className="my-1 border-t border-line" />
            <MenuItem focusTrigger={false} icon={<Trash2 className="size-4" />} onSelect={() => setConfirmDelete(true)} tone="danger">
              Delete
            </MenuItem>
          </Menu>
          <ConfirmModal
            confirmLabel="Delete"
            description={<>Delete “{prompt.title}” and all its versions? This cannot be undone.</>}
            onClose={() => setConfirmDelete(false)}
            onConfirm={remove}
            open={confirmDelete}
            title={isNote ? "Delete this note?" : "Delete this prompt?"}
          />
        </div>
      </div>

      {editing ? (
        <div className="space-y-4 border-t border-line p-4">
          <PromptForm
            categories={categories}
            defaultCategoryId={category?.id ?? null}
            defaultKind={prompt.kind}
            // Keyed by version so the form shows the newest text after a save or restore.
            key={prompt.version}
            onCancel={() => onEdit(false)}
            onSaved={(text) => { onEdit(false); onNotice({ tone: "success", text }); }}
            prompt={prompt}
          />
          <UsefulPromptHistory versions={prompt.versions} />
          <div className="flex justify-end border-t border-line pt-3">
            <DeletePromptButton onNotice={onNotice} prompt={prompt} />
          </div>
        </div>
      ) : null}
    </article>
  );
}

// Adds a prompt or note, or with prompt saves a new version of one.
function PromptForm({
  prompt,
  categories,
  defaultCategoryId,
  defaultKind,
  onSaved,
  onCancel,
}: {
  prompt?: UsefulPrompt;
  categories: UsefulPromptCategory[];
  defaultCategoryId: string | null;
  defaultKind: UsefulPromptKind;
  onSaved: (text: string) => void;
  onCancel: () => void;
}) {
  const [kind, setKind] = useState<UsefulPromptKind>(defaultKind);
  const [state, formAction, isPending] = useActionState(async (previous: PromptActionState, formData: FormData) => {
    const result = await saveUsefulPromptAction(previous, formData);
    if (result.success) onSaved(result.success);
    return result;
  }, initialState);
  const fieldKey = prompt?.promptKey ?? "new";

  return (
    <form action={formAction} className="space-y-3">
      {prompt ? <input name="promptKey" type="hidden" value={prompt.promptKey} /> : null}
      <input name="kind" type="hidden" value={kind} />
      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto_14rem]">
        <Field htmlFor={`usefulPromptTitle-${fieldKey}`} label="Title" required>
          <Input
            autoFocus={!prompt}
            defaultValue={prompt?.title ?? ""}
            id={`usefulPromptTitle-${fieldKey}`}
            maxLength={USEFUL_PROMPT_TITLE_MAX}
            name="title"
            placeholder={kind === "note" ? "e.g. Interview tips for Telekom" : "e.g. Rewrite a rejection reply"}
            required
          />
        </Field>
        <div className="min-w-0 space-y-1.5">
          <span className="block text-xs font-semibold text-fg-soft">Type</span>
          <div aria-label="Type" className="inline-flex h-10 items-center rounded-control border border-line bg-card p-0.5 shadow-sm" role="radiogroup">
            {(["prompt", "note"] as const).map((option) => (
              <button
                aria-checked={kind === option}
                className={cn(
                  "flex h-full items-center gap-1.5 rounded-md px-3 text-xs font-semibold transition-colors",
                  kind === option ? "bg-primary text-white" : "text-fg-muted hover:bg-line-soft hover:text-fg",
                )}
                key={option}
                onClick={() => setKind(option)}
                role="radio"
                type="button"
              >
                {option === "note" ? <StickyNote aria-hidden="true" className="size-3.5" /> : <FileText aria-hidden="true" className="size-3.5" />}
                {option === "note" ? "Note" : "Prompt"}
              </button>
            ))}
          </div>
        </div>
        <Field htmlFor={`usefulPromptCategory-${fieldKey}`} label="Category">
          <Select defaultValue={defaultCategoryId ?? ""} id={`usefulPromptCategory-${fieldKey}`} name="categoryId">
            <option value="">Uncategorised</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>{category.name}</option>
            ))}
          </Select>
        </Field>
      </div>
      <Field htmlFor={`usefulPromptContent-${fieldKey}`} label={kind === "note" ? "Note" : "Prompt"} required>
        <Textarea
          className={cn("min-h-48 resize-y text-xs leading-5", kind === "prompt" && "font-mono")}
          defaultValue={prompt?.content ?? ""}
          id={`usefulPromptContent-${fieldKey}`}
          maxLength={USEFUL_PROMPT_CONTENT_MAX}
          name="content"
          required
          rows={10}
        />
      </Field>
      {state.error ? <p className="rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger-text ring-1 ring-inset ring-danger-ring" role="alert">{state.error}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button icon={prompt ? <Check className="size-3.5" /> : <Plus className="size-3.5" />} loading={isPending} size="sm" type="submit">
          {isPending ? "Saving..." : prompt ? "Save" : kind === "note" ? "Add note" : "Add prompt"}
        </Button>
        <Button onClick={onCancel} size="sm" variant="ghost">Cancel</Button>
      </div>
    </form>
  );
}

export function CopyPromptButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      icon={copied ? <Check className="size-3.5 text-emerald-600" /> : <Copy className="size-3.5" />}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          setCopied(false);
        }
      }}
      size="sm"
      variant="secondary"
    >
      {copied ? "Copied" : label}
    </Button>
  );
}

function DeletePromptButton({ prompt, onNotice }: { prompt: UsefulPrompt; onNotice: (notice: Notice) => void }) {
  const [pending, startTransition] = useTransition();
  const remove = () =>
    startTransition(async () => {
      const formData = new FormData();
      formData.set("promptKey", prompt.promptKey);
      const result = await deleteUsefulPromptAction(initialState, formData);
      onNotice(result.error ? { tone: "error", text: result.error } : { tone: "success", text: `“${prompt.title}” deleted.` });
    });
  return (
    <ConfirmDialog
      confirmLabel="Delete"
      description={<>Delete “{prompt.title}” and all its versions? This cannot be undone.</>}
      disabled={pending}
      onConfirm={remove}
      title={prompt.kind === "note" ? "Delete this note?" : "Delete this prompt?"}
      trigger={pending ? "Deleting..." : "Delete"}
      triggerIcon={pending ? <LoadingIcon className="size-3.5" /> : <Trash2 className="size-3.5" />}
      triggerVariant="dangerSoft"
    />
  );
}

// Every earlier version: when it was saved, its title and text, to copy or put back as the newest.
function UsefulPromptHistory({ versions }: { versions: UsefulPromptVersion[] }) {
  const earlier = versions.slice(1);
  if (!earlier.length) return <p className="text-[11px] text-fg-faint">No earlier versions yet. Each save of the text adds one.</p>;
  return (
    <details className="rounded-lg border border-line">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-[11px] font-semibold text-fg-soft hover:bg-line-soft [&::-webkit-details-marker]:hidden">
        <History className="size-3.5 text-fg-muted" />
        History ({versions.length} versions)
      </summary>
      <ol className="divide-y divide-line border-t border-line">
        {earlier.map((version) => <HistoryEntry key={version.id} version={version} />)}
      </ol>
    </details>
  );
}

function HistoryEntry({ version }: { version: UsefulPromptVersion }) {
  const [state, formAction, isPending] = useActionState(restoreUsefulPromptAction, initialState);
  return (
    <li>
      <details>
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 px-3 py-2 text-xs hover:bg-line-soft [&::-webkit-details-marker]:hidden">
          <span className="rounded bg-line-soft px-1.5 py-0.5 text-[10px] font-semibold text-fg-soft">v{version.version}</span>
          <span className="text-fg-muted"><SavedAt value={version.savedAt} /></span>
          <span className="min-w-0 flex-1 truncate font-medium text-fg">{version.title}</span>
        </summary>
        <div className="space-y-2 px-3 pb-3">
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-subtle p-3 font-mono text-[11px] leading-5 text-fg-soft">
            {version.content}
          </pre>
          <form action={formAction} className="flex flex-wrap items-center gap-2">
            <input name="versionId" type="hidden" value={version.id} />
            <CopyPromptButton text={version.content} />
            <Button icon={<RotateCcw className="size-3.5" />} loading={isPending} size="sm" type="submit" variant="soft">
              {isPending ? "Restoring..." : `Restore version ${version.version}`}
            </Button>
          </form>
          {state.error || state.success ? (
            <p className={cn("text-[11px]", state.error ? "text-danger-text" : "text-success-text")} role={state.error ? "alert" : "status"}>
              {state.error ?? state.success}
            </p>
          ) : null}
        </div>
      </details>
    </li>
  );
}

// The same ask-first dialog as ConfirmDialog, opened from a menu item instead of its own button.
function ConfirmModal({
  open,
  title,
  description,
  confirmLabel,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);

  return (
    <dialog
      aria-describedby={descriptionId}
      aria-labelledby={titleId}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-card border border-line bg-card p-5 text-fg shadow-2xl backdrop:bg-slate-950/50 backdrop:backdrop-blur-[2px]"
      onClick={(event) => { if (event.target === event.currentTarget) dialog.current?.close(); }}
      onClose={onClose}
      ref={dialog}
    >
      <h2 className="text-base font-semibold" id={titleId}>{title}</h2>
      <div className="mt-2 text-sm leading-6 text-fg-muted" id={descriptionId}>{description}</div>
      <div className="mt-5 flex justify-end gap-2">
        {/* Cancel is first, so Enter on the opened dialog never confirms by accident. */}
        <Button autoFocus onClick={() => dialog.current?.close()} variant="secondary">Cancel</Button>
        <Button onClick={() => { dialog.current?.close(); onConfirm(); }} variant="danger">{confirmLabel}</Button>
      </div>
    </dialog>
  );
}
