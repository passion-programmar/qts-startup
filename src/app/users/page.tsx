import type { Metadata } from "next";
import type { ReactNode } from "react";
import { sql } from "drizzle-orm";
import { redirect } from "next/navigation";
import { PeopleTree, type PeopleTreeUser } from "@/app/components/people-tree";
import { peopleTreeSummary } from "@/app/components/people-tree-summary";
import { PageHeader } from "@/app/ui/page-header";
import { CandidateBoard, type CandidateRowData } from "@/app/users/candidate-board";
import { CreateUserForm, CredentialResetForm, DeleteStaffUserForm } from "@/app/users/staff-forms";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { countryCodeOf } from "@/server/users/country-code";
import { linkedInStatusOf } from "@/server/users/linkedin-status";
import { djinniStatusOf } from "@/server/users/djinni-status";
import { managerCanUseDjinni } from "@/server/users/djinni-access";
import { linkedInProfileCompletion } from "@/server/users/linkedin-profile";
import { openLoginPassword } from "@/server/users/login-password";
import { separateLoginName } from "@/lib/login-name";

export const instant = false;

export const metadata: Metadata = {
  title: "Users | QTS",
};

// Only what the list shows; the edit page loads a candidate's full profile itself.
type UserRow = {
  id: string;
  role: string;
  parent_user_id: string | null;
  display_name: string | null;
  login_name: string | null;
  blocked_at: Date | string | null;
  deleted_at: Date | string | null;
  avatar_updated_at: Date | string | null;
  login_password_sealed: string | null;
  first_name: string | null;
  last_name: string | null;
  candidate_email: string | null;
  phone: string | null;
  country: string | null;
  linkedin_status: string | null;
  linkedin_profile_checks: string[] | null;
  linkedin_status_changed_at: Date | string | null;
  djinni_status: string | null;
  djinni_status_changed_at: Date | string | null;
  category_id: string | null;
  manager_category: string | null;
  manager_category_color: string | null;
  category_name: string | null;
  category_color: string | null;
  career_titles: string[] | null;
};

function userName(user: UserRow): string {
  if (user.role !== "account") return user.display_name ?? "Staff user";
  return [user.first_name, user.last_name].filter(Boolean).join(" ") || "Incomplete candidate profile";
}

export default async function UsersPage({
  searchParams,
}: {
  searchParams: Promise<{ category?: string | string[] }>;
}) {
  const actor = await getCurrentUser();
  if (!actor) redirect("/login");
  const categoryParam = (await searchParams).category;
  const requestedCategory = typeof categoryParam === "string" ? categoryParam : "";

  const includeBlocked = actor.role === "super_admin";
  const result = await db.execute<UserRow>(sql`
    with recursive visible_users as (
      select id, role, parent_user_id, display_name, login_name, blocked_at, deleted_at, avatar_updated_at,
        login_password_sealed
      from users
      where id = ${actor.id}

      union all

      select child.id, child.role, child.parent_user_id, child.display_name,
        child.login_name, child.blocked_at, child.deleted_at, child.avatar_updated_at,
        child.login_password_sealed
      from users as child
      inner join visible_users as parent on child.parent_user_id = parent.id
      -- Inactive and deleted candidate accounts stay visible to their Manager.
      where ${includeBlocked} or child.blocked_at is null or child.role = 'account'
    )
    select
      visible_users.id, visible_users.role, visible_users.parent_user_id, visible_users.display_name,
      visible_users.login_name, visible_users.blocked_at, visible_users.deleted_at, visible_users.avatar_updated_at,
      -- Sign-in passwords leave the database for the Super Admin only (Change credentials).
      case when ${includeBlocked} and visible_users.role <> 'account' then visible_users.login_password_sealed end as login_password_sealed,
      profiles.first_name, profiles.last_name, profiles.candidate_email, profiles.phone, profiles.country,
      profiles.linkedin_status, profiles.linkedin_status_changed_at, profiles.linkedin_profile_checks,
      profiles.djinni_status, profiles.djinni_status_changed_at,
      profiles.category_id, profiles.manager_category, profiles.manager_category_color,
      categories.name as category_name, categories.color as category_color,
      -- Career titles, current job first then newest (People › Copy career titles, 2026-12-09).
      case when visible_users.role = 'account' then (
        select json_agg(btrim(e.job_title) order by e.is_current desc, e.end_date desc nulls first, e.start_date desc nulls last, e.sort_order asc)
          from experiences e where e.profile_user_id = visible_users.id and btrim(e.job_title) <> ''
      ) end as career_titles
    from visible_users
    left join profiles on profiles.user_id = visible_users.id
    left join categories on categories.id = profiles.category_id
    order by
      profiles.first_name nulls last,
      profiles.last_name nulls last,
      visible_users.display_name nulls last,
      visible_users.login_name nulls last,
      visible_users.id
  `);

  return actor.role === "manager"
    ? <CandidateList djinniEnabled={await managerCanUseDjinni(actor.id)} requestedCategory={requestedCategory} rows={result.rows} />
    : <StaffList actorId={actor.id} actorRole={actor.role} rows={result.rows} />;
}

// A Manager's candidates: status cards, search and category tabs over a short table (candidate-board.tsx).
async function CandidateList({ rows, requestedCategory, djinniEnabled }: { rows: UserRow[]; requestedCategory: string; djinniEnabled: boolean }) {
  // Deleted candidates are listed on the Removed tab with their bid count (2026-12-05): one grouped
  // read, and only when there are deleted candidates.
  const deletedIds = rows.filter((row) => row.role === "account" && row.deleted_at).map((row) => row.id);
  const bidCounts = new Map<string, number>();
  if (deletedIds.length) {
    const counted = await db.execute<{ candidate_id: string; bids: number }>(sql`
      select candidate_id, count(*)::integer as bids
      from bids
      where candidate_id in (${sql.join(deletedIds.map((id) => sql`${id}::uuid`), sql`, `)})
      group by candidate_id
    `);
    for (const row of counted.rows) bidCounts.set(row.candidate_id, Number(row.bids));
  }
  // Grouped under each category (A–Z); the query's name order stays within a category.
  const candidates: CandidateRowData[] = rows
    .filter((candidate) => candidate.role === "account")
    .sort((a, b) => (a.category_name ?? "Global").localeCompare(b.category_name ?? "Global"))
    .map((candidate) => ({
      id: candidate.id,
      name: userName(candidate),
      categoryKey: candidate.category_id ?? "global",
      categoryName: candidate.category_name ?? "Global",
      categoryColor: candidate.category_color,
      label: candidate.manager_category ?? "",
      // A category with a Super Admin colour decides the label colour.
      labelColor: candidate.category_color || candidate.manager_category_color,
      email: candidate.candidate_email,
      phone: candidate.phone,
      country: candidate.country?.trim() || null,
      countryCode: countryCodeOf(candidate.country),
      linkedinStatus: linkedInStatusOf(candidate.linkedin_status),
      linkedinProfile: linkedInProfileCompletion(candidate.linkedin_profile_checks),
      linkedinChangedAt: candidate.linkedin_status_changed_at ? new Date(candidate.linkedin_status_changed_at).toISOString() : null,
      djinniStatus: djinniStatusOf(candidate.djinni_status),
      djinniChangedAt: candidate.djinni_status_changed_at ? new Date(candidate.djinni_status_changed_at).toISOString() : null,
      active: !candidate.blocked_at,
      deleted: Boolean(candidate.deleted_at),
      deletedAt: candidate.deleted_at ? new Date(candidate.deleted_at).toISOString() : null,
      bidCount: candidate.deleted_at ? bidCounts.get(candidate.id) ?? 0 : null,
      careerTitles: Array.isArray(candidate.career_titles) ? candidate.career_titles : [],
    }));

  return (
    <main className="space-y-4 py-1">
      <PageHeader title="Candidate accounts" />
      {/* Add candidate sits in the board's sticky tab bar (2026-12-05). */}
      {/* Djinni shows only for a Manager the Super Admin assigned it to (2026-12-24). */}
      <CandidateBoard candidates={candidates} djinniEnabled={djinniEnabled} initialCategory={requestedCategory} />
    </main>
  );
}

// Super Admin and Admin: everyone below them as a tree (Admin → Manager → candidates, 2026-11-28),
// with Reset login and Delete beside each staff member for the Super Admin.
function StaffList({ rows, actorId, actorRole }: { rows: UserRow[]; actorId: string; actorRole: string }) {
  const directReportsByUserId = new Map<string, UserRow[]>();
  const peersByParentAndRole = new Map<string, UserRow[]>();
  for (const user of rows) {
    if (user.parent_user_id) {
      const reports = directReportsByUserId.get(user.parent_user_id) ?? [];
      reports.push(user);
      directReportsByUserId.set(user.parent_user_id, reports);
    }
    const peerKey = `${user.parent_user_id ?? "root"}:${user.role}`;
    const peers = peersByParentAndRole.get(peerKey) ?? [];
    peers.push(user);
    peersByParentAndRole.set(peerKey, peers);
  }
  const createRole = actorRole === "super_admin" ? "admin" : "manager";

  const treeUsers: PeopleTreeUser[] = rows
    .filter((user) => user.role !== "super_admin" && user.id !== actorId)
    .map((user) => ({
      id: user.id,
      role: user.role,
      parentId: user.parent_user_id,
      name: userName(user),
      login: user.login_name,
      email: user.candidate_email,
      category: user.category_name,
      blocked: Boolean(user.blocked_at),
      deleted: Boolean(user.deleted_at),
      avatarVersion: user.avatar_updated_at ? new Date(user.avatar_updated_at).getTime() : null,
    }));

  const actions: Record<string, ReactNode> = {};
  if (actorRole === "super_admin") {
    for (const person of rows) {
      if (person.role === "account" || person.role === "super_admin" || !person.login_name) continue;
      const directReports = directReportsByUserId.get(person.id) ?? [];
      const replacementUsers = (peersByParentAndRole.get(`${person.parent_user_id ?? "root"}:${person.role}`) ?? [])
        .filter((peer) => peer.id !== person.id && peer.role === person.role && peer.parent_user_id === person.parent_user_id && !peer.blocked_at)
        .map((peer) => ({ id: peer.id, name: separateLoginName(userName(peer), peer.login_name) ? `${userName(peer)} (@${peer.login_name})` : userName(peer) }));
      actions[person.id] = (
        <>
          <CredentialResetForm loginName={person.login_name} savedPassword={openLoginPassword(person.login_password_sealed)} userId={person.id} />
          <DeleteStaffUserForm reportsCount={directReports.length} replacementUsers={replacementUsers} userId={person.id} />
        </>
      );
    }
  }

  return (
    <main className="space-y-4 py-1">
      <PageHeader
        actions={<CreateUserForm role={createRole} />}
        title="People"
      />
      <section className="overflow-hidden rounded-card border border-line bg-card shadow-sm">
        <div className="flex items-center justify-between border-b border-line px-5 py-3 text-xs text-fg-muted">
          <span className="font-semibold uppercase tracking-wider">Admins, Managers and candidates</span>
          <span className="tabular-nums">{peopleTreeSummary(treeUsers)}</span>
        </div>
        <PeopleTree actions={actions} profileLinks={actorRole === "super_admin"} users={treeUsers} />
      </section>
    </main>
  );
}
