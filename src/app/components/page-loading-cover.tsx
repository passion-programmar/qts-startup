"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { LoadingCover } from "@/app/ui/loading-cover";
import { useAnyPageLoading } from "./page-loading";

/**
 * (2026-12-25, the Manager) One loading signal for the whole page: the window dims with a spinner
 * while new data loads, after a link click (menu, tabs, time range) or a filter, page button or search
 * (usePageLoading). A page that opens with a skeleton shows the same cover over it (page-skeletons).
 * Saves keep the spinner on their own button. Render inside <Suspense> (it reads the address).
 */
export function PageLoadingCover() {
  const reported = useAnyPageLoading();
  const address = `${usePathname()}?${useSearchParams().toString()}`;
  const [linkClicked, setLinkClicked] = useState(false);

  // The new page has arrived once the address changes.
  const [shownAddress, setShownAddress] = useState(address);
  if (shownAddress !== address) {
    setShownAddress(address);
    setLinkClicked(false);
  }

  useEffect(() => {
    // Next's <Link> cancels the browser's own page load (defaultPrevented) and loads the page itself.
    function onClick(event: MouseEvent) {
      if (!event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement) || (link.target && link.target !== "_self") || link.hasAttribute("download")) return;
      const to = new URL(link.href, window.location.href);
      if (to.origin !== window.location.origin) return;
      // The same page, or only a #part of it: nothing loads.
      if (to.pathname === window.location.pathname && to.search === window.location.search) return;
      setLinkClicked(true);
    }
    window.addEventListener("click", onClick);
    return () => window.removeEventListener("click", onClick);
  }, []);

  // A page that never arrives (lost connection) does not keep the cover up.
  useEffect(() => {
    if (!linkClicked) return;
    const timer = setTimeout(() => setLinkClicked(false), 15_000);
    return () => clearTimeout(timer);
  }, [linkClicked]);

  if (!reported && !linkClicked) return null;
  return (
    <div aria-live="polite" role="status">
      <span className="sr-only">Loading</span>
      <LoadingCover />
    </div>
  );
}
