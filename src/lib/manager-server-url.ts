/**
 * (2026-12-11) A Manager's QTS address (Super Admin › Managers › Hosting link): only the origin of an
 * https address, e.g. "https://qts-2.vercel.app". Empty = the built-in address (null). Anything else
 * (http, a path that is not just "/", user:password@) is refused, so the extension never gets a bad one.
 */
export function normalizeManagerServerUrl(value: string): string | null | false {
  const trimmed = value.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return false;
  if (url.pathname.replace(/\/+$/, "") !== "") return false;
  return url.origin;
}
