import { LoadingIcon } from "@/app/components/loading-icon";

/** The whole window dimmed, with a spinner in the middle; it fades in after 200 ms (globals.css), so a
 *  quick load does not flash it. Used while a page loads new data and over the loading skeletons. */
export function LoadingCover() {
  return (
    <div aria-hidden="true" className="page-loading-cover">
      <div className="page-loading-cover__box">
        <LoadingIcon className="size-5 text-indigo-500" />
        Loading…
      </div>
    </div>
  );
}
