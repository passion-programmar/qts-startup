"use client";

import { useActionState, useEffect, useRef, useState, startTransition } from "react";
import { Camera, Download, Trash2 } from "lucide-react";
import { saveAvatarAction, type ProfileState } from "@/app/profile/actions";
import { UserAvatar } from "@/app/components/user-avatar";
import { Button, buttonClass } from "@/app/ui/button";
import { AVATAR_SIZE, avatarUrl } from "@/lib/avatar";
import { separateLoginName } from "@/lib/login-name";
import { Badge } from "@/app/ui/badge";
import { ConfirmDialog } from "@/app/ui/confirm-dialog";
import { Menu, MenuItem } from "@/app/ui/menu";

const initialState: ProfileState = { error: null, success: null };

// Cuts the middle square out of the chosen photo and shrinks it to AVATAR_SIZE, so only a small
// image (usually 10-40 KB) is sent and kept. WebP where the browser can make it, else JPEG.
/**
 * (2026-12-24) Saves the person's photo as a JPG or PNG file (QTS may keep it as WebP): drawn in the
 * browser and named after them. JPG gets a white background, as it has no transparency.
 */
async function downloadPhoto(url: string, name: string, format: "jpg" | "png"): Promise<void> {
  const response = await fetch(url);
  if (!response.ok) throw new Error("photo not found");
  const image = await createImageBitmap(await response.blob());
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no canvas");
  if (format === "jpg") {
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  context.drawImage(image, 0, 0);
  image.close();
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, format === "jpg" ? "image/jpeg" : "image/png", 0.92));
  if (!blob) throw new Error("not converted");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `${name.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "my"}-photo.${format}`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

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

/**
 * The photo, name (and an older, different login name) on My profile; the photo replaces the initials
 * everywhere. (2026-12-24) Stacked: the page's left card, photo above the name, role and buttons.
 */
export function AvatarForm({
  userId,
  displayName,
  loginName,
  avatarVersion,
  role,
}: {
  userId: string;
  displayName: string;
  loginName: string;
  avatarVersion: number | null;
  /** The role's name, shown as a tag under the name. */
  role?: string;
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
    <div className="flex min-w-0 flex-col items-center gap-3 text-center">
      <button
        aria-label={avatarVersion ? "Change photo" : "Upload photo"}
        // (2026-12-24) A white ring with a soft shadow around the photo (#fff: the dark theme remaps "white").
        className="group relative shrink-0 rounded-full bg-[#fff] p-1 shadow-[0_4px_18px_-4px_rgb(15_23_42/0.45)] transition-shadow hover:shadow-[0_6px_24px_-4px_rgb(15_23_42/0.6)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-wait"
        disabled={isPending}
        onClick={() => inputRef.current?.click()}
        title={avatarVersion ? "Change photo" : "Upload photo"}
        type="button"
      >
        <UserAvatar
          className="flex size-30 items-center justify-center overflow-hidden rounded-full bg-linear-to-br from-indigo-500 to-violet-500 text-3xl font-bold text-white"
          src={shownSrc}
          user={{ id: userId, displayName, avatarVersion }}
        />
        <span className="absolute inset-1 flex items-center justify-center rounded-full bg-slate-950/45 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
          <Camera aria-hidden="true" className="size-7" />
        </span>
        {/* (2026-12-24) Always visible, so the photo reads as something to click. */}
        <span aria-hidden="true" className="absolute bottom-1 right-1 flex size-8 items-center justify-center rounded-full bg-primary text-white shadow-sm ring-4 ring-card transition-transform group-hover:scale-110">
          <Camera className="size-4" />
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
      <div className="flex w-full min-w-0 flex-col items-center">
        <p className="max-w-full truncate text-lg font-semibold text-fg">{displayName}</p>
        {separateLoginName(displayName, loginName) ? <p className="mt-0.5 max-w-full truncate text-sm text-fg-muted">@{loginName}</p> : null}
        {role ? <Badge className="mt-1.5" tone="primary">{role}</Badge> : null}
        {/* (2026-12-24) One row: Change photo, and Remove as a small bin (rarely used; red on hover). */}
        <div className="mt-4 flex items-center justify-center gap-2">
          <Button icon={<Camera className="size-3.5" />} loading={isPending} onClick={() => inputRef.current?.click()} size="sm" variant="secondary">
            {avatarVersion ? "Change photo" : "Upload photo"}
          </Button>
          {avatarVersion !== null && (
            // (2026-12-24) Download the saved photo (the 256 px copy QTS keeps) as a JPG or PNG file.
            <Menu
              align="end"
              label="Download photo"
              title="Download photo"
              trigger={<Download aria-hidden="true" className="size-3.5 shrink-0" />}
              triggerClassName={buttonClass({ variant: "secondary", size: "sm", className: "size-8 px-0! shadow-none text-fg-muted" })}
            >
              {(["jpg", "png"] as const).map((format) => (
                <MenuItem
                  icon={<Download aria-hidden="true" className="size-4" />}
                  key={format}
                  onSelect={() => {
                    setReadError(null);
                    downloadPhoto(avatarUrl(userId, avatarVersion), displayName, format).catch(() => setReadError("The photo could not be downloaded. Please try again."));
                  }}
                >
                  {format === "jpg" ? "Download JPG" : "Download PNG"}
                </MenuItem>
              ))}
            </Menu>
          )}
          {avatarVersion !== null && (
            // (2026-12-24) Asks first: one click on the bin no longer removes the photo.
            <ConfirmDialog
              confirmLabel="Remove photo"
              description="Your initials show in its place everywhere. You can upload a photo again at any time."
              disabled={isPending}
              onConfirm={() => send("remove")}
              title="Remove your photo?"
              trigger={null}
              triggerClassName="size-8 px-0! shadow-none text-fg-muted hover:border-danger-ring hover:bg-danger-soft hover:text-danger-text"
              triggerIcon={<Trash2 aria-hidden="true" className="size-3.5 shrink-0" />}
              triggerLabel="Remove photo"
            />
          )}
        </div>
        {error && <p className="mt-2 text-xs text-danger-text" role="alert">{error}</p>}
        {!error && state.success && !isPending && <p className="mt-2 text-xs text-success-text" role="status">{state.success}</p>}
      </div>
    </div>
  );
}
