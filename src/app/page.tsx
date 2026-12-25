import { ArrowRight, BriefcaseBusiness, Tags, Users } from "lucide-react";
import { sql } from "drizzle-orm";
import Link from "next/link";
import type { ReactNode } from "react";
import { ManagerOverview } from "@/app/components/manager-overview";
import { PeopleTree, type PeopleTreeUser } from "@/app/components/people-tree";
import { peopleTreeSummary } from "@/app/components/people-tree-summary";
import { RecentSignIns, type StaffSignIns } from "@/app/components/recent-sign-ins";
import { Card, CardHeader } from "@/app/ui/card";
import { cn } from "@/app/ui/cn";
import { PageHeader } from "@/app/ui/page-header";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/session";
import { parseAnalysisView } from "@/server/analysis/analysis-values";

export const instant = false;

type WorkspaceUserRow = {
  id: string;
  role: string;
  parent_user_id: string | null;
  display_name: string | null;
  login_name: string | null;
  blocked_at: Date | null;
  created_at: Date | string;
  avatar_updated_at: Date | string | null;
  first_name: string | null;
  last_name: string | null;
  candidate_email: string | null;
  category_name: string | null;
};

type LoginHistoryRow = {
  user_id: string;
  role: string;
  display_name: string | null;
  avatar_updated_at: Date | string | null;
  logged_in_at: Date | string;
};

function displayUserName(user: WorkspaceUserRow): string {
  if (user.role !== "account") return user.display_name ?? "Staff user";
  const name = [user.first_name, user.last_name].filter(Boolean).join(" ");
  return name || "Incomplete candidate profile";
}

function asDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function plural(count: number, word: string): string {
  return `${count} ${count === 1 ? word : `${word}s`}`;
}

const tileTones = {
  primary: "bg-primary-soft text-primary-text ring-primary-ring",
  success: "bg-success-soft text-success-text ring-success-ring",
  warning: "bg-warning-soft text-warning-text ring-warning-ring",
};

// (2026-12-25, the Manager) A count with a line saying what is in it, a soft coloured icon, and a link to
// the page where those people or categories are managed.
function StatTile({ label, value, detail, icon, tone, href }: {
  label: string;
  value: number;
  detail: string;
  icon: ReactNode;
  tone: keyof typeof tileTones;
  href?: string;
}) {
  const body = (
    <>
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm font-medium text-fg-muted">{label}</p>
        <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-control ring-1 [&>svg]:size-4.5", tileTones[tone])}>{icon}</span>
      </div>
      <p className="-mt-1 text-3xl font-semibold tracking-tight text-fg tabular-nums">{value}</p>
      <p className="mt-2 flex items-center justify-between gap-2 text-xs text-fg-muted">
        <span className="truncate">{detail}</span>
        {href ? <ArrowRight aria-hidden="true" className="size-3.5 shrink-0 -translate-x-1 opacity-0 transition group-hover:translate-x-0 group-hover:opacity-100" /> : null}
      </p>
    </>
  );
  return href ? (
    <Link className="group block min-w-0 rounded-card border border-line bg-card p-5 shadow-sm transition hover:border-primary-ring hover:shadow-md sm:p-6" href={href}>
      {body}
    </Link>
  ) : (
    <Card>{body}</Card>
  );
}

// Super Admin and Admin start here. A Manager signs in to Jobs; their Overview here shows bids and
// interviews over time (this week day by day; ?back=N earlier weeks; ?range=month|year; ?tz=cet|ro).
export default async function Home({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const currentUser = await requireUser();
  if (currentUser.role === "manager") {
    return <ManagerOverview user={currentUser} view={parseAnalysisView(await searchParams)} />;
  }
  const canViewBlocked = currentUser.role === "super_admin";

  // The three reads don't depend on each other, so they run together (one wait, not three).
  const [visibleResult, categoryResult, loginResult] = await Promise.all([
    db.execute<WorkspaceUserRow>(sql`
      with recursive visible_users as (
        select id, role, parent_user_id, display_name, login_name, blocked_at, created_at, avatar_updated_at
        from users
        where id = ${currentUser.id}

        union all

        select child.id, child.role, child.parent_user_id, child.display_name,
          child.login_name, child.blocked_at, child.created_at, child.avatar_updated_at
        from users as child
        inner join visible_users as parent on child.parent_user_id = parent.id
        where ${canViewBlocked} or child.blocked_at is null
      )
      select
        visible_users.id, visible_users.role, visible_users.parent_user_id, visible_users.display_name, visible_users.login_name,
        visible_users.blocked_at, visible_users.created_at, visible_users.avatar_updated_at,
        profiles.first_name, profiles.last_name, profiles.candidate_email,
        categories.name as category_name
      from visible_users
      left join profiles on profiles.user_id = visible_users.id
      left join categories on categories.id = profiles.category_id
      order by visible_users.created_at desc
    `),
    db.execute<{ count: number }>(sql`select count(*)::int as count from categories`),
    // Each staff member's last five sign-ins, read from the (user, time) index instead of ranking
    // every sign-in ever recorded.
    canViewBlocked
      ? db.execute<LoginHistoryRow>(sql`
          select users.id as user_id, users.role, users.display_name, users.avatar_updated_at, recent.logged_in_at
          from users
          cross join lateral (
            select login_history.logged_in_at
            from login_history
            where login_history.user_id = users.id
            order by login_history.logged_in_at desc, login_history.id desc
            limit 5
          ) as recent
          where users.role <> 'account'
          order by recent.logged_in_at desc
        `)
      : Promise.resolve({ rows: [] as LoginHistoryRow[] }),
  ]);
  const workspaceUsers = visibleResult.rows;
  const activeUsers = workspaceUsers.filter((user) => !user.blocked_at);
  const candidateCount = activeUsers.filter((user) => user.role === "account").length;
  const inactiveCandidates = workspaceUsers.filter((user) => user.role === "account" && user.blocked_at).length;
  // Team members: the staff below the viewer, as in the list below.
  const team = activeUsers.filter((user) => user.role !== "account" && user.role !== "super_admin" && user.id !== currentUser.id);
  const teamDetail = [
    [team.filter((user) => user.role === "admin").length, "admin"],
    [team.filter((user) => user.role === "manager").length, "manager"],
  ].filter(([count]) => count).map(([count, word]) => plural(count as number, word as string)).join(" · ") || "No one yet";
  const categoriesInUse = new Set(activeUsers.filter((user) => user.role === "account" && user.category_name).map((user) => user.category_name)).size;
  const categoryCount = categoryResult.rows[0]?.count ?? 0;
  // One line per staff member, newest sign-in first (the rows already come newest first).
  const signIns = new Map<string, StaffSignIns>();
  for (const login of loginResult.rows) {
    const person = signIns.get(login.user_id) ?? {
      id: login.user_id,
      name: login.display_name ?? "Staff user",
      role: login.role,
      avatarVersion: login.avatar_updated_at ? asDate(login.avatar_updated_at).getTime() : null,
      times: [],
    };
    person.times.push(asDate(login.logged_in_at));
    signIns.set(login.user_id, person);
  }
  // Everyone below the viewer, grouped Admin → Manager → candidates.
  const treeUsers: PeopleTreeUser[] = workspaceUsers
    .filter((user) => user.role !== "super_admin" && user.id !== currentUser.id)
    .map((user) => ({
      id: user.id,
      role: user.role,
      parentId: user.parent_user_id,
      name: displayUserName(user),
      login: user.login_name,
      email: user.candidate_email,
      category: user.category_name,
      blocked: Boolean(user.blocked_at),
      avatarVersion: user.avatar_updated_at ? asDate(user.avatar_updated_at).getTime() : null,
    }));

  return (
    <main className="mx-auto max-w-[1440px] space-y-6 py-1 2xl:max-w-none">
      <PageHeader
        title="Workspace overview"
      />

      <section aria-label="Workspace summary" className="grid gap-4 sm:grid-cols-3">
        <StatTile detail={teamDetail} href="/users" icon={<Users />} label="Team members" tone="primary" value={team.length} />
        {/* (2026-12-20) "Active": blocked candidates are not counted here, but the list below counts them. */}
        <StatTile
          detail={inactiveCandidates ? `${inactiveCandidates} inactive · ${candidateCount + inactiveCandidates} in all` : "All active"}
          href="/users"
          icon={<BriefcaseBusiness />}
          label="Active candidates"
          tone="success"
          value={candidateCount}
        />
        <StatTile
          detail={`${categoriesInUse} in use`}
          href={canViewBlocked ? "/categories" : undefined}
          icon={<Tags />}
          label="Categories"
          tone="warning"
          value={categoryCount}
        />
      </section>

      <Card flush className="overflow-hidden">
        {/* (2026-12-25) The counts under the title; inactive candidates show on each row, so the
            "N blocked" line under the list is gone. */}
        <CardHeader
          className="border-b border-line-soft px-5 py-4 sm:px-6"
          description={peopleTreeSummary(treeUsers)}
          icon={<Users />}
          title="People in your workspace"
        />
        <PeopleTree profileLinks={canViewBlocked} users={treeUsers} />
      </Card>

      {canViewBlocked ? <RecentSignIns now={new Date()} staff={[...signIns.values()]} /> : null}
    </main>
  );
}
