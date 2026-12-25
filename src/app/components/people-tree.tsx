"use client";

// Everyone below the viewer as a tree (2026-11-28): each Admin with their Managers, each Manager with
// their candidates (closed until clicked). Used by the Super Admin / Admin Overview and People pages.
// (2026-12-25, the Manager) Redesigned: the role sits under the name, and every row ends in the same
// column, "N candidates · active · inactive" over a bar of how many are active; a click on the row
// opens what is under it.
import { useState, type ReactNode } from "react";
import { ChevronRight, ExternalLink } from "lucide-react";
import { UserAvatar } from "@/app/components/user-avatar";
import { Badge } from "@/app/ui/badge";
import { cn } from "@/app/ui/cn";
import { separateLoginName } from "@/lib/login-name";

export type PeopleTreeUser = {
  id: string;
  role: string;
  parentId: string | null;
  name: string;
  login: string | null;
  email: string | null;
  category: string | null;
  blocked: boolean;
  deleted?: boolean;
  // Staff only: when their My profile photo was saved (ms), or null for the initials.
  avatarVersion?: number | null;
};

const byName = (a: PeopleTreeUser, b: PeopleTreeUser) => a.name.localeCompare(b.name);
const isActive = (user: PeopleTreeUser) => !user.blocked && !user.deleted;

function initials(name: string): string {
  const words = name.split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? "") + (words.length > 1 ? words[words.length - 1][0] : "")).toUpperCase() || "?";
}

function plural(count: number, word: string): string {
  return `${count} ${count === 1 ? word : `${word}s`}`;
}

// An Admin's or Manager's photo from My profile, else their initials.
function Avatar({ user, tone }: { user: PeopleTreeUser; tone: "admin" | "manager" }) {
  return (
    <UserAvatar
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold",
        tone === "admin" ? "size-9 bg-primary text-xs text-white" : "size-8 bg-primary-soft text-[11px] text-primary-text",
      )}
      initials={initials(user.name)}
      user={{ id: user.id, displayName: user.name, avatarVersion: user.avatarVersion }}
    />
  );
}

/** "7 candidates   6 active · 1 inactive" over a bar of the active share. */
function CandidateMeter({ candidates }: { candidates: PeopleTreeUser[] }) {
  if (!candidates.length) return <span className="text-xs text-fg-muted">No candidates</span>;
  const active = candidates.filter(isActive).length;
  const inactive = candidates.length - active;
  return (
    <span className="block w-full">
      <span className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs tabular-nums">
        <span className="whitespace-nowrap font-semibold text-fg">{plural(candidates.length, "candidate")}</span>
        <span className="whitespace-nowrap text-fg-muted">
          <span className="font-medium text-success-text">{active} active</span>
          {inactive ? ` · ${inactive} inactive` : null}
        </span>
      </span>
      <span aria-hidden="true" className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-line">
        <span className="block h-full rounded-full bg-success" style={{ width: `${(active / candidates.length) * 100}%` }} />
      </span>
    </span>
  );
}

/**
 * One line of the tree: an arrow, the photo, the name with what they are under it, and the candidate
 * meter at the right. The line opens what is under it; the People page's buttons sit after it.
 */
function TreeRow({
  open,
  onToggle,
  avatar,
  title,
  subtitle,
  meter,
  action,
}: {
  open: boolean;
  onToggle?: () => void;
  avatar?: ReactNode;
  title: ReactNode;
  subtitle?: string;
  meter: ReactNode;
  action?: ReactNode;
}) {
  const content = (
    <>
      <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center text-fg-muted">
        {onToggle ? <ChevronRight className={cn("size-4 transition-transform", open && "rotate-90")} /> : null}
      </span>
      {avatar}
      <span className="min-w-0 flex-1">
        {title}
        {subtitle ? <span className="block truncate text-xs text-fg-muted">{subtitle}</span> : null}
      </span>
      <span className="w-full pl-8 sm:w-64 sm:shrink-0 sm:pl-0">{meter}</span>
    </>
  );
  // Phones: the line takes the full width and the buttons go under it.
  const line = "flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-xl px-2 py-2.5 text-left sm:w-auto sm:flex-1 sm:flex-nowrap";
  return (
    <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
      {onToggle ? (
        <button aria-expanded={open} className={cn(line, "transition-colors hover:bg-subtle")} onClick={onToggle} type="button">
          {content}
        </button>
      ) : (
        <div className={line}>{content}</div>
      )}
      {action ? <div className="flex shrink-0 flex-wrap items-center gap-2 pl-9 sm:pl-0">{action}</div> : null}
    </div>
  );
}

function StaffTitle({ user, size }: { user: PeopleTreeUser; size: "admin" | "manager" }) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-2">
      <span className={cn("truncate font-semibold text-fg", size === "admin" ? "text-[15px]" : "text-sm")}>{user.name}</span>
      {user.blocked ? <Badge tone="danger">Blocked</Badge> : null}
    </span>
  );
}

/** "Manager · @login" (the login only when it differs from the name), plus anything extra. */
function staffSubtitle(user: PeopleTreeUser, role: string, extra?: string): string {
  return [role, separateLoginName(user.name, user.login) ? `@${user.login}` : null, extra].filter(Boolean).join(" · ");
}

/** profileLinks: candidate names open their profile in a new tab (the Super Admin's read-only view). */
export function PeopleTree({
  users,
  actions = {},
  profileLinks = false,
}: {
  users: PeopleTreeUser[];
  actions?: Record<string, ReactNode>;
  profileLinks?: boolean;
}) {
  const children = new Map<string, PeopleTreeUser[]>();
  for (const user of users) {
    if (!user.parentId) continue;
    const list = children.get(user.parentId) ?? [];
    list.push(user);
    children.set(user.parentId, list);
  }
  const below = (id: string, role: string) => (children.get(id) ?? []).filter((user) => user.role === role).sort(byName);
  const admins = users.filter((user) => user.role === "admin").sort(byName);
  const adminIds = new Set(admins.map((admin) => admin.id));
  const managerIds = new Set(users.filter((user) => user.role === "manager").map((user) => user.id));
  // Managers not under a listed Admin (created by the Super Admin) and candidates without a listed Manager.
  const looseManagers = users.filter((user) => user.role === "manager" && !(user.parentId && adminIds.has(user.parentId))).sort(byName);
  const looseCandidates = users.filter((user) => user.role === "account" && !(user.parentId && managerIds.has(user.parentId))).sort(byName);

  if (!admins.length && !looseManagers.length && !looseCandidates.length) {
    return <p className="px-6 py-12 text-center text-sm text-fg-muted">No people yet</p>;
  }

  const managerRows = (managers: PeopleTreeUser[]) => (
    <ul className="space-y-0.5">
      {managers.map((manager) => (
        <ManagerRow action={actions[manager.id]} candidates={below(manager.id, "account")} key={manager.id} manager={manager} profileLinks={profileLinks} />
      ))}
    </ul>
  );
  const candidatesOf = (managers: PeopleTreeUser[]) => managers.flatMap((manager) => below(manager.id, "account"));

  return (
    <div className="divide-y divide-line">
      {admins.map((admin) => {
        const managers = below(admin.id, "manager");
        return (
          <Group
            action={actions[admin.id]}
            avatar={<Avatar tone="admin" user={admin} />}
            key={admin.id}
            meter={<CandidateMeter candidates={candidatesOf(managers)} />}
            subtitle={staffSubtitle(admin, "Admin", plural(managers.length, "manager"))}
            title={<StaffTitle size="admin" user={admin} />}
          >
            {managers.length ? managerRows(managers) : <p className="px-2 py-2 text-sm text-fg-muted">No managers yet</p>}
          </Group>
        );
      })}
      {looseManagers.length ? (
        <Group
          meter={<CandidateMeter candidates={candidatesOf(looseManagers)} />}
          subtitle={plural(looseManagers.length, "manager")}
          title={<span className="text-sm font-semibold text-fg-soft">Managers without an Admin</span>}
        >
          {managerRows(looseManagers)}
        </Group>
      ) : null}
      {looseCandidates.length ? (
        <Group
          meter={<CandidateMeter candidates={looseCandidates} />}
          title={<span className="text-sm font-semibold text-fg-soft">Candidates without a listed Manager</span>}
        >
          <div className="px-2 pb-1">
            <CandidateList candidates={looseCandidates} profileLinks={profileLinks} />
          </div>
        </Group>
      ) : null}
    </div>
  );
}

// An Admin (or a group without one) with what sits under it; open at first.
function Group({
  avatar,
  title,
  subtitle,
  meter,
  action,
  children,
}: {
  avatar?: ReactNode;
  title: ReactNode;
  subtitle?: string;
  meter: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  return (
    <section className="px-3 py-3 sm:px-4">
      <TreeRow action={action} avatar={avatar} meter={meter} onToggle={() => setOpen((value) => !value)} open={open} subtitle={subtitle} title={title} />
      {/* The line down from the arrow joins the Managers to their Admin. */}
      {open ? <div className="mt-1 ml-[17px] border-l border-line pl-3">{children}</div> : null}
    </section>
  );
}

// A Manager; a click shows their candidates.
function ManagerRow({
  manager,
  candidates,
  action,
  profileLinks,
}: {
  manager: PeopleTreeUser;
  candidates: PeopleTreeUser[];
  action?: ReactNode;
  profileLinks: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <TreeRow
        action={action}
        avatar={<Avatar tone="manager" user={manager} />}
        meter={<CandidateMeter candidates={candidates} />}
        onToggle={candidates.length ? () => setOpen((value) => !value) : undefined}
        open={open}
        subtitle={staffSubtitle(manager, "Manager")}
        title={<StaffTitle size="manager" user={manager} />}
      />
      {open ? (
        <div className="pb-2 pl-10 pr-2 pt-1">
          <CandidateList candidates={candidates} profileLinks={profileLinks} />
        </div>
      ) : null}
    </li>
  );
}

function CandidateList({ candidates, profileLinks }: { candidates: PeopleTreeUser[]; profileLinks: boolean }) {
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-card">
      {candidates.map((candidate) => (
        <li className="grid grid-cols-1 gap-1 px-3 py-2 text-sm sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1.3fr)_minmax(0,1fr)_auto] sm:items-center sm:gap-3" key={candidate.id}>
          {profileLinks ? (
            <a
              className={cn("inline-flex min-w-0 items-center gap-1.5 font-medium hover:text-primary-text hover:underline", isActive(candidate) ? "text-fg" : "text-fg-muted")}
              href={`/users/${candidate.id}/edit`}
              rel="noopener"
              target="_blank"
              title="Open the profile (view only) in a new tab"
            >
              <span className="truncate">{candidate.name}</span>
              <ExternalLink aria-hidden="true" className="size-3 shrink-0 opacity-60" />
            </a>
          ) : (
            <span className={cn("truncate font-medium", isActive(candidate) ? "text-fg" : "text-fg-muted")}>{candidate.name}</span>
          )}
          <span className="truncate text-xs text-fg-muted">{candidate.email || "No email"}</span>
          <span className="truncate text-xs text-fg-muted">{candidate.category || "Global"}</span>
          <span className="justify-self-start sm:justify-self-end">
            {candidate.deleted ? (
              <Badge tone="danger">Deleted</Badge>
            ) : candidate.blocked ? (
              <Badge dot>Inactive</Badge>
            ) : (
              <Badge dot tone="success">Active</Badge>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}
