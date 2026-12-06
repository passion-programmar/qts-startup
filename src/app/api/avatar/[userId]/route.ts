import { and, eq, ne } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { users } from "@/db/schema";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { fromAvatarDataUrl } from "@/server/users/avatar";

// A staff member's photo from My profile, for signed-in staff only. The address carries the photo's
// version (?v=), so the browser keeps it for good and asks again only after a new photo is saved:
// the database is read once per photo per browser, not on every page.

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const notFound = () => new Response(null, { status: 404, headers: { "Cache-Control": "private, no-store" } });

export async function GET(request: NextRequest, { params }: { params: Promise<{ userId: string }> }) {
  const viewer = await getCurrentUser();
  if (!viewer) return new Response(null, { status: 401, headers: { "Cache-Control": "private, no-store" } });

  const { userId } = await params;
  if (!uuidPattern.test(userId)) return notFound();

  const [row] = await db
    .select({ image: users.avatarImage, updatedAt: users.avatarUpdatedAt })
    .from(users)
    .where(and(eq(users.id, userId), ne(users.role, "account")))
    .limit(1);
  const photo = row?.image ? fromAvatarDataUrl(row.image) : null;
  if (!photo || !row?.updatedAt) return notFound();

  const current = request.nextUrl.searchParams.get("v") === String(row.updatedAt.getTime());
  return new Response(new Uint8Array(photo.bytes), {
    headers: {
      "Content-Type": photo.type,
      "Content-Length": String(photo.bytes.length),
      "Cache-Control": current ? "private, max-age=31536000, immutable" : "private, no-cache",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
