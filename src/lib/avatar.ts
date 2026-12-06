// The staff photo from My profile: shared by the profile form (which shrinks the photo in the browser),
// the save action and every place that shows a person's round avatar.

// The browser cuts the chosen photo to a square of this many pixels before sending it.
export const AVATAR_SIZE = 256;
// What the server accepts after that shrinking (a 256 px photo is usually 10-40 KB).
export const AVATAR_MAX_BYTES = 200_000;

// The photo's address. The version (when it was saved) changes with every new photo, so a browser
// keeps each one for good and never shows an old photo.
export function avatarUrl(userId: string, version: number): string {
  return `/api/avatar/${userId}?v=${version}`;
}

export function initialsOf(name: string): string {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "Q";
}
