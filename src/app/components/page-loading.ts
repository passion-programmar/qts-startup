import { useEffect, useSyncExternalStore } from "react";

// (2026-12-25) Parts of a page that load new data with their own router.push (a table's page buttons,
// per page and search; the Jobs and Interviews filters and tabs) report it here. While one waits, the
// page shows its loading cover (PageLoadingCover). Link clicks are watched by the cover itself.
let waiting = 0;
const listeners = new Set<() => void>();

function change(by: number) {
  waiting += by;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Tells the page that new data is on the way while `pending` is true. */
export function usePageLoading(pending: boolean) {
  useEffect(() => {
    if (!pending) return;
    change(1);
    return () => change(-1);
  }, [pending]);
}

/** True while some part of the page waits for new data. */
export function useAnyPageLoading() {
  return useSyncExternalStore(subscribe, () => waiting > 0, () => false);
}
