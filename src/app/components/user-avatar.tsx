"use client";

import { useState } from "react";
import { avatarUrl, initialsOf } from "@/lib/avatar";

type AvatarUser = { id: string; displayName: string; avatarVersion?: number | null };

/**
 * A person's round avatar: their photo from My profile, or their initials when there is none (or the
 * photo cannot be loaded). The circle's size and colours come from className.
 */
export function UserAvatar({
  user,
  className,
  src,
  initials,
}: {
  user: AvatarUser;
  className?: string;
  src?: string | null;
  // Letters to show without a photo, when a list builds them its own way.
  initials?: string;
}) {
  const url = src ?? (user.avatarVersion ? avatarUrl(user.id, user.avatarVersion) : null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const showPhoto = url !== null && url !== failedUrl;
  return (
    <span aria-hidden="true" className={className}>
      {showPhoto ? (
        // eslint-disable-next-line @next/next/no-img-element -- a small, already-sized photo from our own route
        <img alt="" className="size-full rounded-full object-cover" decoding="async" draggable={false} onError={() => setFailedUrl(url)} src={url} />
      ) : (
        (initials ?? initialsOf(user.displayName))
      )}
    </span>
  );
}
