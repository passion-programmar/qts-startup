import "server-only";

import { eq } from "drizzle-orm";
import { cleanLayoutTheme, type LayoutTheme } from "@/app/pdf/layout-settings";
import { settings } from "@/db/schema";
import { db } from "@/lib/db";
import type { PdfTemplate } from "@/server/pdf/pdf-templates";
import { allManagersTemplateStylesKey, readTemplateStyles, type TemplateStyles } from "@/server/pdf/template-style-values";

export { allManagersTemplateStylesKey, readTemplateStyles, templateStylesKey, type TemplateStyles, withTemplateStyle } from "@/server/pdf/template-style-values";

/** The template styles every Manager's Generation prints with. */
export async function loadTemplateStyles(): Promise<TemplateStyles> {
  const [row] = await db.select({ value: settings.value }).from(settings)
    .where(eq(settings.key, allManagersTemplateStylesKey)).limit(1);
  return readTemplateStyles(row?.value);
}

/** Saves (or, with an empty style, removes) one template's style for every Manager; gives all styles. */
export async function saveTemplateStyle(actorId: string, template: PdfTemplate, style: LayoutTheme): Promise<TemplateStyles> {
  const styles = await loadTemplateStyles();
  const clean = cleanLayoutTheme(style);
  if (Object.keys(clean).length) styles[template] = clean;
  else delete styles[template];
  const key = allManagersTemplateStylesKey;
  if (Object.keys(styles).length) {
    await db.insert(settings)
      .values({ key, value: styles, updatedByUserId: actorId })
      .onConflictDoUpdate({ target: settings.key, set: { value: styles, updatedByUserId: actorId, updatedAt: new Date() } });
  } else {
    await db.delete(settings).where(eq(settings.key, key));
  }
  return styles;
}
