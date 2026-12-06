"use client";

import { useActionState, useEffect, useRef, useState, startTransition } from "react";
import { Camera, Trash2 } from "lucide-react";
import { saveAvatarAction, type ProfileState } from "@/app/profile/actions";
import { UserAvatar } from "@/app/components/user-avatar";
import { Button } from "@/app/ui/button";
import { AVATAR_SIZE } from "@/lib/avatar";

const initialState: ProfileState = { error: null, success: null };

// Cuts the middle square out of the chosen photo and shrinks it to AVATAR_SIZE, so only a small
// image (usually 10-40 KB) is sent and kept. WebP where the browser can make it, else JPEG.
async function shrinkPhoto(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const side = Math.min(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = AVATAR_SIZE;
    canvas.height = AVATAR_SIZE;
    const context = canvas.getContext("2d");
    if (!context || side === 0) throw new Error("No picture");
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, AVATAR_SIZE, AVATAR_SIZE);
    const encode = (type: string, quality: number) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
    const webp = await encode("image/webp", 0.86);
    const blob = webp?.type === "image/webp" ? webp : await encode("image/jpeg", 0.88);
    if (!blob) throw new Error("No picture");
    return blob;
  } finally {
    bitmap.close();
  }
}

/** The photo, name and login name at the top of My profile; the photo replaces the initials everywhere. */
export function AvatarForm({
  userId,
  displayName,
  loginName,
  avatarVersion,
}: {
  userId: string;
  displayName: string;
  loginName: string;
  avatarVersion: number | null;
}) {
  const [state, formAction, isPending] = useActionState(saveAvatarAction, initialState);
  const [preview, setPreview] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  }, [preview]);

  const send = (intent: "save" | "remove", photo?: Blob) => {
    const data = new FormData();
    data.set("intent", intent);
    if (photo) data.set("avatar", photo, photo.type === "image/webp" ? "avatar.webp" : "avatar.jpg");
    startTransition(() => formAction(data));
  };

  const choose = async (file: File | undefined) => {
    if (inputRef.current) inputRef.current.value = "";
    if (!file) return;
    setReadError(null);
    try {
      const photo = await shrinkPhoto(file);
      setPreview(URL.createObjectURL(photo));
      send("save", photo);
    } catch {
      setReadError("That file could not be read as a photo. Choose a JPG, PNG or WebP image.");
    }
  };

  // While saving, the new photo already shows; afterwards the saved one (or the initials).
  const shownSrc = isPending && preview ? preview : undefined;
  const error = readError ?? state.error;

  return (
    <div className="flex min-w-0 items-center gap-4">
      <button
        aria-label={avatarVersion ? "Change photo" : "Upload photo"}
        className="group relative shrink-0 rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-wait"
        disabled={isPending}
        onClick={() => inputRef.current?.click()}
        title={avatarVersion ? "Change photo" : "Upload photo"}
        type="button"
      >
        <UserAvatar
          className="flex size-14 items-center justify-center overflow-hidden rounded-full bg-linear-to-br from-indigo-500 to-violet-500 text-lg font-bold text-white shadow-md shadow-indigo-500/25"
          src={shownSrc}
          user={{ id: userId, displayName, avatarVersion }}
        />
        <span className="absolute inset-0 flex items-center justify-center rounded-full bg-slate-950/45 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
          <Camera aria-hidden="true" className="size-5" />
        </span>
      </button>
      <input
        accept="image/*"
        className="hidden"
        onChange={(event) => void choose(event.target.files?.[0])}
        ref={inputRef}
        tabIndex={-1}
        type="file"
      />
      <div className="min-w-0">
        <p className="truncate text-base font-semibold text-fg">{displayName}</p>
        <p className="mt-0.5 truncate text-sm text-fg-muted">@{loginName}</p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button icon={<Camera className="size-3.5" />} loading={isPending} onClick={() => inputRef.current?.click()} size="sm" variant="secondary">
            {avatarVersion ? "Change photo" : "Upload photo"}
          </Button>
          {avatarVersion !== null && (
            <Button disabled={isPending} icon={<Trash2 className="size-3.5" />} onClick={() => send("remove")} size="sm" variant="ghost">
              Remove
            </Button>
          )}
          {error && <span className="text-xs text-rose-600" role="alert">{error}</span>}
          {!error && state.success && !isPending && <span className="text-xs text-emerald-600" role="status">{state.success}</span>}
        </div>
      </div>
    </div>
  );
}
