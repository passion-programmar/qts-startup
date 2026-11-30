import { pdfTemplateValues, type PdfTemplate } from "@/server/pdf/pdf-templates";

// Which PDF templates each Manager's Generation rotates through (2026-11-30): Super Admin switches
// templates off per Manager in the grid on Settings → Managers. One settings row holds the templates
// switched OFF, { managerId: [template, …] }, so a template added later is on for everyone until
// switched off. A template that is off is never used for that Manager's new résumés; at least one
// template always stays on.
export const pdfTemplateRotationSettingKey = "pdf_template_rotation";

export type PdfTemplatesOff = Record<string, PdfTemplate[]>;

/** The saved off-lists, keeping only templates still in use. */
export function readPdfTemplatesOff(value: unknown): PdfTemplatesOff {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: PdfTemplatesOff = {};
  for (const [managerId, list] of Object.entries(value as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    const off = pdfTemplateValues.filter((template) => list.includes(template));
    if (off.length > 0) result[managerId] = off;
  }
  return result;
}

/** A Manager's off-list after one change; null when it would switch every template off. */
export function changeTemplatesOff(current: readonly PdfTemplate[], change: { template: PdfTemplate | "all"; on: boolean }): PdfTemplate[] | null {
  if (change.template === "all") return change.on ? [] : null;
  const template = change.template;
  const off = change.on ? current.filter((item) => item !== template) : [...new Set([...current, template])];
  const kept = pdfTemplateValues.filter((item) => off.includes(item));
  return kept.length >= pdfTemplateValues.length ? null : kept;
}
