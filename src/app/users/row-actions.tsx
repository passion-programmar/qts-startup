"use client";

// The controls in each candidate row of the People list that save something or copy text.
import { startTransition, useActionState, useRef, useState, type ReactNode } from "react";
import { Ban, Check, ChevronDown, Copy, Ellipsis, Eye, LoaderCircle, Pencil, Trash2 } from "lucide-react";
import { deleteCandidateAccountAction, setDjinniStatusAction, setLinkedInStatusAction, toggleCandidateAccountStatusAction, type UserActionState } from "@/app/users/actions";
import { DJINNI_STATUS_LABELS, DJINNI_STATUSES, type DjinniStatus } from "@/server/users/djinni-status";
import { LINKEDIN_STATUS_LABELS, LINKEDIN_STATUSES, type LinkedInStatus } from "@/server/users/linkedin-status";
import { Button } from "@/app/ui/button";
import { cn } from "@/app/ui/cn";
import { Menu, MenuItem, MenuLink } from "@/app/ui/menu";
import { Switch } from "@/app/ui/switch";

const initialState: UserActionState = { error: null, success: null };

/** The page's "Copied" message listens for this (see CopyToast in candidate-board.tsx). */
export const COPIED_EVENT = "qts:copied";

function RowError({ message }: { message: string | null }) {
  return message ? (
    <span className="mt-1 block max-w-40 text-[11px] leading-tight text-danger-text" role="alert">{message}</span>
  ) : null;
}

/**
 * Active / Inactive. An inactive candidate is left out of Get JD, Generation and Apply. Clicking the
 * switch asks Yes / No first (user, 2026-11-28); Yes saves.
 */
export function ToggleCandidateAccountStatusForm({
  userId,
  candidateName,
  active,
}: {
  userId: string;
  candidateName: string;
  active: boolean;
}) {
  const [state, formAction, isPending] = useActionState(toggleCandidateAccountStatusAction, initialState);
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <form action={formAction} onSubmit={() => dialog.current?.close()}>
      <input name="userId" type="hidden" value={userId} />
      {/* (2026-12-20) No "Active" / "Inactive" word beside it, so the People table fits a laptop window:
          the column is named Active, the switch shows on or off, an inactive row is faded, and the
          tooltip says which; while saving, the knob spins. */}
      <Switch
        aria-label={active ? `Set ${candidateName} inactive` : `Set ${candidateName} active`}
        checked={active}
        loading={isPending}
        onClick={() => dialog.current?.showModal()}
        title={active ? "Active: click to set inactive" : "Inactive: click to set active"}
        tone="success"
      />
      <dialog
        aria-labelledby={`active-title-${userId}`}
        className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-card border border-line bg-card p-5 text-left text-fg shadow-2xl backdrop:bg-slate-950/50 backdrop:backdrop-blur-[2px]"
        onClick={(event) => {
          if (event.target === event.currentTarget) dialog.current?.close();
        }}
        ref={dialog}
      >
        <h2 className="text-base font-semibold" id={`active-title-${userId}`}>
          {active ? `Set ${candidateName} inactive?` : `Set ${candidateName} active?`}
        </h2>
        <p className="mt-2 text-sm leading-6 text-fg-muted">
          {active
            ? "They will be left out of Get JD, Generation and Apply until set active again."
            : "They will be used again for Get JD, Generation and Apply."}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          {/* No is first and focused, so Enter never changes it by accident. */}
          <Button autoFocus onClick={() => dialog.current?.close()} variant="secondary">No</Button>
          <Button type="submit" variant={active ? "danger" : "primary"}>{active ? "Yes, set inactive" : "Yes, set active"}</Button>
        </div>
      </dialog>
      <RowError message={state.error} />
    </form>
  );
}

/**
 * The row's ⋯ menu: Edit (View for a deleted candidate) and Delete. Delete works only for an
 * inactive candidate (the server refuses an active one too) and asks first.
 */
export function CandidateRowMenu({
  userId,
  candidateName,
  active,
  deleted,
}: {
  userId: string;
  candidateName: string;
  active: boolean;
  deleted: boolean;
}) {
  const [state, formAction, isPending] = useActionState(deleteCandidateAccountAction, initialState);
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <div className="flex flex-col items-end">
      <Menu
        align="end"
        label={`Actions for ${candidateName}`}
        trigger={isPending
          ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
          : <Ellipsis aria-hidden="true" className="size-4" />}
        triggerClassName="inline-flex size-8 items-center justify-center rounded-control text-fg-muted transition-colors hover:bg-line-soft hover:text-fg focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-55"
        disabled={isPending}
      >
        <>
            <MenuLink href={`/users/${userId}/edit`} newTab icon={deleted ? <Eye aria-hidden="true" className="size-4" /> : <Pencil aria-hidden="true" className="size-4" />}>
              {deleted ? "View profile" : "Edit profile"}
            </MenuLink>
            {deleted ? null : (
              <MenuItem
                disabled={active}
                focusTrigger={false}
                hint={active ? "Set inactive first" : undefined}
                icon={<Trash2 aria-hidden="true" className="size-4" />}
                onSelect={() => dialog.current?.showModal()}
                tone="danger"
              >
                Delete
              </MenuItem>
            )}
        </>
      </Menu>
      <dialog
        aria-labelledby={`delete-title-${userId}`}
        className="m-auto w-[calc(100%-2rem)] max-w-md rounded-card border border-line bg-card p-5 text-left text-fg shadow-2xl backdrop:bg-slate-950/50 backdrop:backdrop-blur-[2px]"
        onClick={(event) => {
          if (event.target === event.currentTarget) dialog.current?.close();
        }}
        ref={dialog}
      >
        <h2 className="text-base font-semibold" id={`delete-title-${userId}`}>Delete {candidateName}?</h2>
        <p className="mt-2 text-sm leading-6 text-fg-muted">
          Their profile, Jobs, Bids and history stay viewable but read-only, and they are no longer used for Get JD, Generation or Apply. This cannot be undone.
        </p>
        <form action={formAction} className="mt-5 flex justify-end gap-2" onSubmit={() => dialog.current?.close()}>
          <input name="userId" type="hidden" value={userId} />
          {/* Cancel is first, so Enter on the opened dialog never deletes by accident. */}
          <Button autoFocus onClick={() => dialog.current?.close()} variant="secondary">Cancel</Button>
          <Button type="submit" variant="danger">Delete candidate</Button>
        </form>
      </dialog>
      <RowError message={state.error} />
    </div>
  );
}

/** Text that copies itself when clicked; the page then shows "Copied". "icon" adds a copy icon on hover. */
export function CopyableAccountField({
  value,
  ariaLabel,
  className = "",
  icon = false,
  children,
}: {
  value: string;
  ariaLabel: string;
  className?: string;
  icon?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      aria-label={ariaLabel}
      className={cn("group/copy inline-flex max-w-full cursor-pointer items-center gap-1.5 text-left transition-colors hover:text-primary-text", className)}
      onClick={() => {
        navigator.clipboard.writeText(value).then(
          () => window.dispatchEvent(new CustomEvent(COPIED_EVENT, { detail: value })),
          () => window.dispatchEvent(new CustomEvent(COPIED_EVENT, { detail: null })),
        );
      }}
      title="Click to copy"
      type="button"
    >
      {children}
      {icon ? <Copy aria-hidden="true" className="size-3.5 shrink-0 opacity-0 transition-opacity group-hover/copy:opacity-70 group-focus-visible/copy:opacity-70" /> : null}
    </button>
  );
}

// Each LinkedIn status in the app's own badge colours (src/app/ui/badge.tsx), right in both themes.
export const LINKEDIN_STATUS_STYLES: Record<LinkedInStatus, { dot: string; badge: string }> = {
  none: { dot: "bg-slate-400", badge: "bg-line-soft text-fg-muted ring-line" },
  live: { dot: "bg-success", badge: "bg-success-soft text-success-text ring-success-ring" },
  // 2026-12-05: Applying in LinkedIn blue (the list shows LinkedInStatusIcon instead of a chip).
  applying: { dot: "bg-[#0A66C2]", badge: "bg-[#0A66C2]/15 text-[#0A66C2] ring-[#0A66C2]/40 dark:text-[#7DB8F0]" },
  blocked: { dot: "bg-danger", badge: "bg-danger-soft text-danger-text ring-danger-ring" },
};

// The LinkedIn "in" letters (the official glyph shape) inside a 24 × 24 square.
const LINKEDIN_GLYPH =
  "M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 4.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zM7.119 20.452H3.555V9h3.564v11.452z";

/**
 * The LinkedIn status as a logo (2026-12-05): Applying = solid blue with a glow (used for Easy Apply),
 * Live = blue outline with a green dot (works, not used to apply), Blocked = faint outline with a red ⊘.
 * None = faint grey dashed outline. "list" is the People list size, "menu" the menu and form size.
 */
export function LinkedInStatusIcon({ status, size = "list" }: { status: LinkedInStatus; size?: "list" | "menu" }) {
  const box = size === "list" ? "size-[22px]" : "size-[18px]";
  return (
    <span aria-hidden="true" className={cn("relative inline-flex shrink-0", box)}>
      {status === "none" ? (
        // An empty slot (2026-12-05): faint grey dashed outline, no badge.
        <svg className="size-full text-slate-400/80 dark:text-slate-500" viewBox="0 0 24 24">
          <rect fill="none" height="22.4" rx="4.5" stroke="currentColor" strokeDasharray="3 2.4" strokeWidth="1.4" width="22.4" x=".8" y=".8" />
          <path d={LINKEDIN_GLYPH} fill="currentColor" opacity=".55" />
        </svg>
      ) : status === "applying" ? (
        <svg className="size-full drop-shadow-[0_0_6px_rgba(10,102,194,0.6)]" viewBox="0 0 24 24">
          <rect fill="#0A66C2" height="24" rx="5" width="24" />
          <path d={LINKEDIN_GLYPH} fill="#fff" />
        </svg>
      ) : status === "live" ? (
        <svg className="size-full text-[#0A66C2] dark:text-[#4C9BE8]" viewBox="0 0 24 24">
          <rect fill="none" height="22.4" rx="4.5" stroke="currentColor" strokeWidth="1.6" width="22.4" x=".8" y=".8" />
          <path d={LINKEDIN_GLYPH} fill="currentColor" />
        </svg>
      ) : (
        // (2026-12-24) Blocked like Djinni's: flat, a thin edge and a faint glyph, not a light grey
        // fill (the dark theme flips slate, so the old fill came out pale with white letters).
        <svg className="size-full text-fg-faint" viewBox="0 0 24 24">
          <rect className="stroke-line" fill="none" height="23" rx="4.5" strokeWidth="1" width="23" x=".5" y=".5" />
          <path d={LINKEDIN_GLYPH} fill="currentColor" />
        </svg>
      )}
      {status === "live" ? (
        <span className="absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full bg-success ring-2 ring-card" />
      ) : null}
      {status === "applying" ? (
        // A bright blue check badge (2026-12-05): the account used for Easy Apply.
        <span className="absolute -bottom-1 -right-1 flex size-3 items-center justify-center rounded-full bg-[#1D9BF0] ring-2 ring-card">
          <Check className="size-2 text-white" strokeWidth={4} />
        </span>
      ) : null}
      {status === "blocked" ? (
        <Ban className="absolute -bottom-1 -right-1 size-3 rounded-full bg-card text-danger" strokeWidth={3} />
      ) : null}
    </span>
  );
}

const LINKEDIN_STATUS_HINTS: Record<LinkedInStatus, string> = {
  none: "No LinkedIn account yet",
  live: "Account works",
  applying: "Account used to apply",
  blocked: "Account blocked",
};

/**
 * The LinkedIn account signal: a badge that opens a menu (None / Live / Applying / Blocked). A new
 * choice asks Yes / No first (user, 2026-11-28) and is saved on Yes. Hovering shows since when.
 */
export function LinkedInStatusMenu({
  userId,
  candidateName,
  status,
  changedAt,
}: {
  userId: string;
  candidateName: string;
  status: LinkedInStatus;
  changedAt: string | null;
}) {
  const [state, formAction, isPending] = useActionState(setLinkedInStatusAction, initialState);
  const [picked, setPicked] = useState<LinkedInStatus | null>(null);
  // The choice waiting for Yes / No in the dialog.
  const [asked, setAsked] = useState<LinkedInStatus | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  // While saving, the badge already shows the new choice.
  const shown = isPending && picked ? picked : status;
  const since = changedAt
    ? `${LINKEDIN_STATUS_LABELS[status]} since ${new Date(changedAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`
    : LINKEDIN_STATUS_LABELS[status];

  function ask(next: LinkedInStatus) {
    if (next === status) return;
    setAsked(next);
    dialog.current?.showModal();
  }

  function choose(next: LinkedInStatus) {
    dialog.current?.close();
    setAsked(null);
    setPicked(next);
    const form = new FormData();
    form.set("userId", userId);
    form.set("linkedinStatus", next);
    startTransition(() => formAction(form));
  }

  return (
    <div>
      <Menu
        disabled={isPending}
        label={`LinkedIn status for ${candidateName}`}
        title={`${since} · click to change`}
        trigger={
          // 2026-12-05: in the list every status is its logo alone; the menu still names every status.
          <>
            <LinkedInStatusIcon status={shown} />
            <span className="sr-only">{LINKEDIN_STATUS_LABELS[shown]}</span>
            {isPending
              ? <LoaderCircle aria-hidden="true" className="size-3 animate-spin text-fg-muted" />
              : <ChevronDown aria-hidden="true" className="size-3 text-fg-muted" />}
          </>
        }
        triggerClassName="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md p-1 pr-1.5 text-xs font-semibold transition-colors hover:bg-line-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-wait"
      >
        {LINKEDIN_STATUSES.map((value) => (
          <MenuItem
            checked={value === status}
            hint={LINKEDIN_STATUS_HINTS[value]}
            icon={<LinkedInStatusIcon size="menu" status={value} />}
            key={value}
            focusTrigger={value === status}
            onSelect={() => ask(value)}
          >
            {LINKEDIN_STATUS_LABELS[value]}
          </MenuItem>
        ))}
      </Menu>
      <dialog
        aria-labelledby={`linkedin-title-${userId}`}
        className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-card border border-line bg-card p-5 text-left text-fg shadow-2xl backdrop:bg-slate-950/50 backdrop:backdrop-blur-[2px]"
        onClick={(event) => {
          if (event.target === event.currentTarget) dialog.current?.close();
        }}
        onClose={() => setAsked(null)}
        ref={dialog}
      >
        <h2 className="text-base font-semibold" id={`linkedin-title-${userId}`}>Change LinkedIn status?</h2>
        {asked ? (
          <p className="mt-3 flex flex-wrap items-center gap-2 text-sm text-fg-muted">
            {candidateName}:
            <StatusChip status={status} />
            <span aria-hidden="true">→</span>
            <span className="sr-only">to</span>
            <StatusChip status={asked} />
          </p>
        ) : null}
        <div className="mt-5 flex justify-end gap-2">
          {/* No is first and focused, so Enter never changes the status by accident. */}
          <Button autoFocus onClick={() => dialog.current?.close()} variant="secondary">No</Button>
          <Button onClick={() => asked && choose(asked)}>Yes, change</Button>
        </div>
      </dialog>
      <RowError message={state.error} />
    </div>
  );
}

function StatusChip({ status }: { status: LinkedInStatus }) {
  const style = LINKEDIN_STATUS_STYLES[status];
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset", style.badge)}>
      <span aria-hidden="true" className={cn("size-1.5 rounded-full", style.dot)} />
      {LINKEDIN_STATUS_LABELS[status]}
    </span>
  );
}

// Each Djinni status's dot and chip (filter and Yes / No dialog), in the app's badge colours.
export const DJINNI_STATUS_STYLES: Record<DjinniStatus, { dot: string; badge: string }> = {
  none: { dot: "bg-slate-400", badge: "bg-line-soft text-fg-muted ring-line" },
  live: { dot: "bg-success", badge: "bg-success-soft text-success-text ring-success-ring" },
  blocked: { dot: "bg-danger", badge: "bg-danger-soft text-danger-text ring-danger-ring" },
};

const DJINNI_STATUS_HINTS: Record<DjinniStatus, string> = {
  none: "No Djinni account yet",
  live: "Account works",
  blocked: "Account blocked",
};

/** The Ukrainian flag of the djinni logo, drawn (Windows shows the 🇺🇦 emoji as the letters "UA"). */
function UkraineFlag({ muted = false, className }: { muted?: boolean; className?: string }) {
  return (
    <svg aria-hidden="true" className={cn("shrink-0 overflow-hidden rounded-[1.5px]", muted && "opacity-55 grayscale", className)} viewBox="0 0 3 2">
      <rect fill="#0057B7" height="1" width="3" />
      <rect fill="#FFD700" height="1" width="3" y="1" />
    </svg>
  );
}

/** The djinni logo: the bold word and its flag (white in the dark theme). */
export function DjinniWordmark({ muted = false, className }: { muted?: boolean; className?: string }) {
  return (
    <span aria-hidden="true" className={cn("inline-flex items-center gap-[3px] font-extrabold leading-none tracking-tight", muted ? "text-slate-400 dark:text-slate-500" : "text-fg", className)}>
      djinni
      <UkraineFlag className="h-[7px] w-[10.5px]" muted={muted} />
    </span>
  );
}

/**
 * The Djinni status as a logo tile, like LinkedIn's (2026-12-06). (2026-12-24) In the app's surface
 * colours, not black and grey fills (black was a hole on the dark card, and the grey came out light
 * because the dark theme flips slate): Live = a raised chip with the bright word, the flag and a green
 * dot; Blocked = flat and faint with a red ⊘; None = faint in a dashed outline. "list" is the People
 * list (the whole word, LinkedIn's 22 px height), "menu" the menu's small square (the flag alone).
 */
export function DjinniStatusIcon({ status, size = "list" }: { status: DjinniStatus; size?: "list" | "menu" }) {
  const mark = size === "list"
    ? (
      <span className="inline-flex items-center gap-[3px] text-[12px] font-extrabold leading-none tracking-tight">
        djinni
        <UkraineFlag className="h-[7px] w-[10.5px]" muted={status !== "live"} />
      </span>
    )
    : <UkraineFlag className="h-2 w-3" muted={status !== "live"} />;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center rounded-[5px] border",
        size === "list" ? "h-[22px] px-1.5" : "size-[18px]",
        status === "live"
          ? "border-transparent bg-line-soft text-fg ring-1 ring-inset ring-slate-300"
          : status === "blocked"
            ? "border-transparent text-fg-faint ring-1 ring-inset ring-line"
            : "border-dashed border-slate-300 text-fg-faint opacity-80",
      )}
    >
      {mark}
      {status === "live" ? <span className="absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full bg-success ring-2 ring-card" /> : null}
      {status === "blocked" ? <Ban className="absolute -bottom-1 -right-1 size-3 rounded-full bg-card text-danger" strokeWidth={3} /> : null}
    </span>
  );
}

/**
 * The Djinni account signal: the logo opens a menu (None / Live / Blocked). A new choice asks Yes / No
 * first, like LinkedIn's, and is saved on Yes. Hovering shows since when. Only Live candidates get djinni jobs.
 */
export function DjinniStatusMenu({
  userId,
  candidateName,
  status,
  changedAt,
}: {
  userId: string;
  candidateName: string;
  status: DjinniStatus;
  changedAt: string | null;
}) {
  const [state, formAction, isPending] = useActionState(setDjinniStatusAction, initialState);
  const [picked, setPicked] = useState<DjinniStatus | null>(null);
  const [asked, setAsked] = useState<DjinniStatus | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const shown = isPending && picked ? picked : status;
  const since = changedAt
    ? `${DJINNI_STATUS_LABELS[status]} since ${new Date(changedAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`
    : DJINNI_STATUS_LABELS[status];

  function ask(next: DjinniStatus) {
    if (next === status) return;
    setAsked(next);
    dialog.current?.showModal();
  }

  function choose(next: DjinniStatus) {
    dialog.current?.close();
    setAsked(null);
    setPicked(next);
    const form = new FormData();
    form.set("userId", userId);
    form.set("djinniStatus", next);
    startTransition(() => formAction(form));
  }

  return (
    <div>
      <Menu
        disabled={isPending}
        label={`Djinni status for ${candidateName}`}
        title={`Djinni: ${since} · click to change`}
        trigger={
          <>
            <DjinniStatusIcon status={shown} />
            <span className="sr-only">{DJINNI_STATUS_LABELS[shown]}</span>
            {isPending
              ? <LoaderCircle aria-hidden="true" className="size-3 animate-spin text-fg-muted" />
              : <ChevronDown aria-hidden="true" className="size-3 text-fg-muted" />}
          </>
        }
        triggerClassName="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md p-1 pr-1.5 text-xs font-semibold transition-colors hover:bg-line-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-wait"
      >
        {DJINNI_STATUSES.map((value) => (
          <MenuItem
            checked={value === status}
            hint={DJINNI_STATUS_HINTS[value]}
            icon={<DjinniStatusIcon size="menu" status={value} />}
            key={value}
            focusTrigger={value === status}
            onSelect={() => ask(value)}
          >
            {DJINNI_STATUS_LABELS[value]}
          </MenuItem>
        ))}
      </Menu>
      <dialog
        aria-labelledby={`djinni-title-${userId}`}
        className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-card border border-line bg-card p-5 text-left text-fg shadow-2xl backdrop:bg-slate-950/50 backdrop:backdrop-blur-[2px]"
        onClick={(event) => {
          if (event.target === event.currentTarget) dialog.current?.close();
        }}
        onClose={() => setAsked(null)}
        ref={dialog}
      >
        <h2 className="text-base font-semibold" id={`djinni-title-${userId}`}>Change Djinni status?</h2>
        {asked ? (
          <p className="mt-3 flex flex-wrap items-center gap-2 text-sm text-fg-muted">
            {candidateName}:
            <DjinniStatusChip status={status} />
            <span aria-hidden="true">→</span>
            <span className="sr-only">to</span>
            <DjinniStatusChip status={asked} />
          </p>
        ) : null}
        <div className="mt-5 flex justify-end gap-2">
          {/* No is first and focused, so Enter never changes the status by accident. */}
          <Button autoFocus onClick={() => dialog.current?.close()} variant="secondary">No</Button>
          <Button onClick={() => asked && choose(asked)}>Yes, change</Button>
        </div>
      </dialog>
      <RowError message={state.error} />
    </div>
  );
}

function DjinniStatusChip({ status }: { status: DjinniStatus }) {
  const style = DJINNI_STATUS_STYLES[status];
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset", style.badge)}>
      <span aria-hidden="true" className={cn("size-1.5 rounded-full", style.dot)} />
      {DJINNI_STATUS_LABELS[status]}
    </span>
  );
}
