import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowLeft } from "lucide-react";

/**
 * The title block a page starts with: optional back link, title and actions. No explanation line
 * under the title (2026-11-28: the user found them unneeded on every page).
 */
export function PageHeader({
  title,
  back,
  actions,
}: {
  title: ReactNode;
  back?: { href: string; label: string };
  actions?: ReactNode;
}) {
  // (2026-12-02, the user: no page title shown on any page.) The title stays for screen readers only;
  // the back link and the actions keep their place, and a page with neither takes no space.
  if (!back && !actions) return <h1 className="sr-only">{title}</h1>;
  return (
    <header className="mb-6">
      {back ? (
        <Link className="mb-3 inline-flex items-center gap-1.5 text-sm font-medium text-fg-muted transition-colors hover:text-fg" href={back.href}>
          <ArrowLeft aria-hidden="true" className="size-4" />
          {back.label}
        </Link>
      ) : null}
      <h1 className="sr-only">{title}</h1>
      {actions ? <div className="flex flex-wrap items-center justify-end gap-2">{actions}</div> : null}
    </header>
  );
}
