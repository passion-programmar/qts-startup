import { asc, eq, isNotNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { categories, settings } from "@/db/schema";
import { db } from "@/lib/db";
import { getExtensionManager } from "@/lib/extension-auth";
import { categorySkillsSettingKey } from "@/server/get-jd/category-skills";

// Get JD category hint (manual mode): the category skills lists for the extension's local copy.
// GET ?version=<the copy's version> answers { unchanged: true } when the lists are the same, so the
// extension downloads them only after they change. The hint itself runs in the extension; no JD comes here.

const noStore = { "Cache-Control": "no-store" };

export async function GET(request: Request): Promise<NextResponse> {
  const manager = await getExtensionManager(request);
  if (!manager) {
    return NextResponse.json({ success: false, message: "Your QTS session has ended. Sign in again." }, { status: 401, headers: noStore });
  }

  try {
    const [row] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, categorySkillsSettingKey)).limit(1);
    const shared = row?.value as { version?: unknown } | undefined;
    if (!shared || typeof shared.version !== "string") {
      return NextResponse.json({ success: true, available: false }, { headers: noStore });
    }
    const known = new URL(request.url).searchParams.get("version");
    if (known === shared.version) {
      return NextResponse.json({ success: true, available: true, unchanged: true, version: shared.version }, { headers: noStore });
    }
    const lists = await db
      .select({ id: categories.id, name: categories.name, skills: categories.skills })
      .from(categories)
      .where(isNotNull(categories.skills))
      .orderBy(asc(categories.name));
    return NextResponse.json({
      success: true,
      available: true,
      version: shared.version,
      categories: lists,
      shared,
    }, { headers: noStore });
  } catch (error) {
    console.error("Could not load the Get JD category skills lists.", error);
    return NextResponse.json({ success: false, message: "QTS could not load the category skills lists." }, { status: 500, headers: noStore });
  }
}
