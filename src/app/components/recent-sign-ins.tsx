import { History } from "lucide-react";
import { UserAvatar } from "@/app/components/user-avatar";
import { Card, CardHeader } from "@/app/ui/card";
import { ROMANIA_TIME_ZONE } from "@/lib/romania-time";

// (2026-12-25, the Manager) The Super Admin Overview's sign-ins: one line per staff member (their last
// sign-in, then the four before it) instead of a table row per sign-in. Times are Romania time, like
// the rest of QTS.

export type StaffSignIns = {
  id: string;
  name: string;
  role: string;
  avatarVersion: number | null;
  // Newest first, at most five.
  times: Date[];
};

const roleLabels: Record<string, string> = { super_admin: "Super Admin", admin: "Admin", manager: "Manager" };

const dayKey = (date: Date) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: ROMANIA_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
const clock = (date: Date) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: ROMANIA_TIME_ZONE, hour: "2-digit", minute: "2-digit" }).format(date);
const monthDay = (date: Date) =>
  new Intl.DateTimeFormat("en", { timeZone: ROMANIA_TIME_ZONE, month: "short", day: "numeric" }).format(date);

/** "Today, 09:12", "Yesterday, 18:03" or "Dec 22, 18:03" (Romania time). */
function when(date: Date, now: Date): string {
  const day = dayKey(date);
  if (day === dayKey(now)) return `Today, ${clock(date)}`;
  if (day === dayKey(new Date(now.getTime() - 86_400_000))) return `Yesterday, ${clock(date)}`;
  return `${monthDay(date)}, ${clock(date)}`;
}

/** "just now", "5 min ago", "2 h ago", "3 days ago". */
function ago(date: Date, now: Date): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

const initials = (name: string) => {
  const words = name.split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? "") + (words.length > 1 ? words[words.length - 1][0] : "")).toUpperCase() || "?";
};

export function RecentSignIns({ staff, now }: { staff: StaffSignIns[]; now: Date }) {
  return (
    <Card flush className="overflow-hidden">
      <CardHeader
        className="border-b border-line-soft px-5 py-4 sm:px-6"
        description="Each staff member's last five sign-ins, Romania time."
        icon={<History />}
        title="Recent sign-ins"
      />
      {staff.length ? (
        <>
          <div className="hidden grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)_minmax(0,2fr)] gap-4 border-b border-line-soft bg-subtle px-6 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-fg-muted sm:grid">
            <span>Staff member</span>
            <span>Last sign-in</span>
            <span>Earlier</span>
          </div>
          <ul className="divide-y divide-line-soft">
            {staff.map((person) => {
              const [last, ...earlier] = person.times;
              return (
                <li className="grid grid-cols-1 gap-3 px-5 py-3.5 sm:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)_minmax(0,2fr)] sm:items-center sm:gap-4 sm:px-6" key={person.id}>
                  <span className="flex min-w-0 items-center gap-3">
                    <UserAvatar
                      className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary-soft text-[11px] font-semibold text-primary-text"
                      initials={initials(person.name)}
                      user={{ id: person.id, displayName: person.name, avatarVersion: person.avatarVersion }}
                    />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-semibold text-fg">{person.name}</span>
                      <span className="block text-xs text-fg-muted">{roleLabels[person.role] ?? "Staff"}</span>
                    </span>
                  </span>
                  {last ? (
                    <span className="min-w-0 pl-11 sm:pl-0">
                      <time className="block text-sm font-medium text-fg tabular-nums" dateTime={last.toISOString()}>{when(last, now)}</time>
                      <span className="block text-xs text-fg-muted">{ago(last, now)}</span>
                    </span>
                  ) : null}
                  <span className="flex min-w-0 flex-wrap gap-1.5 pl-11 sm:pl-0">
                    {earlier.length ? (
                      earlier.map((time) => (
                        <time
                          className="rounded-md border border-line-soft bg-subtle px-2 py-0.5 text-xs text-fg-soft tabular-nums"
                          dateTime={time.toISOString()}
                          key={time.getTime()}
                        >
                          {when(time, now)}
                        </time>
                      ))
                    ) : (
                      <span className="text-xs text-fg-muted">No earlier sign-ins</span>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        <p className="px-6 py-12 text-center text-sm text-fg-muted">No sign-ins yet</p>
      )}
    </Card>
  );
}
