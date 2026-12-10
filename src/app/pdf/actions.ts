"use server";

import { layoutThemeFromForm } from "@/app/pdf/layout-settings";
import { requireUser } from "@/lib/session";
import { isPdfTemplate } from "@/server/pdf/pdf-templates";
import { saveTemplateStyle, type TemplateStyles } from "@/server/pdf/template-styles";

export type TemplateStyleResult = { ok: true; styles: TemplateStyles } | { ok: false; message: string };

/**
 * Saves the Resume page's layout settings as the style for one template (an empty form removes it),
 * for every Manager: their Generations then print with it. Super Admin only (2026-12-10).
 */
export async function saveTemplateStyleAction(template: string, form: Record<string, string>): Promise<TemplateStyleResult> {
  const user = await requireUser();
  if (user.role !== "super_admin") return { ok: false, message: "Only Super Admin can save template styles." };
  if (!isPdfTemplate(template)) return { ok: false, message: "Choose one of the QTS templates." };
  if (!form || typeof form !== "object") return { ok: false, message: "The style could not be read." };
  const strings = Object.fromEntries(Object.entries(form).filter(([, value]) => typeof value === "string")) as Record<string, string>;
  try {
    return { ok: true, styles: await saveTemplateStyle(user.id, template, layoutThemeFromForm(strings)) };
  } catch (error) {
    console.error("Could not save the template style.", error);
    return { ok: false, message: "The style could not be saved. Try again." };
  }
}
