import { pdfTemplateLabels, pdfTemplateValues, type PdfTemplate } from "@/server/pdf/pdf-templates";

// Which PDF templates each Manager's Generation uses, and in what order (2026-11-30 on/off,
// 2026-12-10 order). Super Admin sets both per Manager on Settings → Managers.
//
// - "pdf_template_order" = { managerId: [template, …] }: the rotation in its order. Templates not in
//   the list are not used. Generation takes the template after the one this prompt used last
//   (else after the Manager's last one), and after the last one starts again at the first.
// - "pdf_template_rotation" = { managerId: [template, …] }: the templates switched OFF. Kept in step
//   with the order when it is saved; a Manager with no saved order rotates through every template
//   not switched off, in template-number order (a template added later is on for them).
export const pdfTemplateRotationSettingKey = "pdf_template_rotation";
export const pdfTemplateOrderSettingKey = "pdf_template_order";

export type PdfTemplatesOff = Record<string, PdfTemplate[]>;
export type PdfTemplateOrders = Record<string, PdfTemplate[]>;

const numberOf = (template: PdfTemplate) => Number(pdfTemplateLabels[template].match(/\d+/)?.[0] ?? 0);

/** Every template in template-number order (Template 1, 2, 3 …). */
export const pdfTemplatesInNumberOrder: PdfTemplate[] = [...pdfTemplateValues].sort((a, b) => numberOf(a) - numberOf(b));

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

/** One order as saved: known templates only, each once, in the given order; null when none is left. */
export function parsePdfTemplateOrder(list: unknown): PdfTemplate[] | null {
  if (!Array.isArray(list)) return null;
  const order: PdfTemplate[] = [];
  for (const item of list) {
    const template = pdfTemplateValues.find((value) => value === item);
    if (template && !order.includes(template)) order.push(template);
  }
  return order.length > 0 ? order : null;
}

/** The saved orders, per Manager. */
export function readPdfTemplateOrders(value: unknown): PdfTemplateOrders {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: PdfTemplateOrders = {};
  for (const [managerId, list] of Object.entries(value as Record<string, unknown>)) {
    const order = parsePdfTemplateOrder(list);
    if (order) result[managerId] = order;
  }
  return result;
}

/** A Manager's rotation: their saved order, else every template not switched off, in number order. */
export function rotationOf(order: PdfTemplate[] | undefined, off: readonly PdfTemplate[] | undefined): PdfTemplate[] {
  if (order?.length) return order;
  const kept = pdfTemplatesInNumberOrder.filter((template) => !off?.includes(template));
  return kept.length > 0 ? kept : [...pdfTemplatesInNumberOrder];
}

/** The off-list that matches an order: every template not in it. */
export function offListOf(order: readonly PdfTemplate[]): PdfTemplate[] {
  return pdfTemplateValues.filter((template) => !order.includes(template));
}
