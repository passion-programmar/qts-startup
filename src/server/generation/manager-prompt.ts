import "server-only";

import { neonSql } from "@/lib/db";
import { isPdfTemplate, pdfTemplateValues, type PdfTemplate } from "@/server/pdf/pdf-templates";
import { pdfTemplateRotationSettingKey } from "@/server/pdf/template-rotation";
export { composeGenerationPrompt } from "@/server/generation/generation-prompt";
export type { GenerationJob } from "@/server/generation/generation-prompt";

export class MissingDocumentPromptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MissingDocumentPromptError";
  }
}

export type GenerationSetup = {
  promptTemplate: string;
  pdfTemplate: PdfTemplate;
  // The prompt version used: one of the Manager's own, or Super Admin's default.
  promptId: string;
};

/**
 * Picks the prompt and PDF template for one Generation, one by one in rotation.
 *
 * The prompt is the Manager's own prompt they used longest ago (a new one first), or Super
 * Admin's default prompt when they have none. The template rotates the same way through the
 * templates Super Admin picked for the Manager (all when none are picked). Both are read from the Manager's past Generation runs, which record what each used.
 */
export async function getManagerGenerationSetup(
  managerId: string,
  selectedPromptId?: string | null,
): Promise<GenerationSetup> {
  const ownRows = selectedPromptId
    ? await neonSql`
    select id, prompt_template
    from prompts
    where id = ${selectedPromptId}::uuid
      and owner_manager_id = ${managerId}::uuid
      and provider = 'openai'
      and purpose = 'document_generation'
      and is_active
      and archived_at is null
    limit 1
  `
    : await neonSql`
    select prompt.id, prompt.prompt_template
    from prompts prompt
    where prompt.owner_manager_id = ${managerId}::uuid
      and prompt.provider = 'openai'
      and prompt.purpose = 'document_generation'
      and prompt.is_active
      and prompt.archived_at is null
    order by (
        select max(run.created_at)
        from generation_runs run
        join prompts used on used.id = run.prompt_id
        where run.manager_id = ${managerId}::uuid
          and used.prompt_group_id = prompt.prompt_group_id
      ) asc nulls first,
      (select min(first.created_at) from prompts first where first.prompt_group_id = prompt.prompt_group_id) asc
    limit 1
  `;
  const promptRows = selectedPromptId
    ? ownRows
    : ownRows.length > 0 ? ownRows : await neonSql`
    select id, prompt_template
    from prompts
    where owner_manager_id is null
      and provider = 'openai'
      and purpose = 'document_generation'
      and is_active
      and is_default
      and archived_at is null
    limit 1
  `;
  const promptId = String(promptRows[0]?.id ?? "");
  const promptTemplate = String(promptRows[0]?.prompt_template ?? "").trim();
  if (!promptId || !promptTemplate) {
    if (selectedPromptId) {
      throw new MissingDocumentPromptError(
        "The selected prompt is no longer active or is not available to this Manager. Choose another prompt and queue the job again.",
      );
    }
    throw new MissingDocumentPromptError(
      "You have no prompts and there is no default prompt. Add a prompt on the My AI prompt page, or ask your Super Admin to set a default.",
    );
  }

  // Templates Super Admin switched off for this Manager (template-rotation.ts) come last, read in the
  // same query, so they are never picked while any template is on.
  // Each prompt takes its own turn through the templates (2026-11-30): the template this prompt used
  // longest ago first, then the one used longest ago by any prompt. With one shared turn, two prompts
  // taking turns over an even number of templates always met the same templates (Templates 14 and 15
  // only ever got MSK_Generation_2, which writes few bold keywords).
  const templateRows = await neonSql`
    select template
    from unnest(${[...pdfTemplateValues]}::text[]) with ordinality as rotation(template, position)
    order by exists (
        select 1 from settings
        where settings.key = ${pdfTemplateRotationSettingKey}
          and settings.value -> ${managerId}::text @> jsonb_build_array(rotation.template)
      ) asc,
      (
        select max(run.created_at)
        from generation_runs run
        join prompts used on used.id = run.prompt_id
        where run.manager_id = ${managerId}::uuid
          and run.pdf_template = rotation.template
          and used.prompt_group_id = (select chosen.prompt_group_id from prompts chosen where chosen.id = ${promptId}::uuid)
      ) asc nulls first,
      (
        select max(run.created_at)
        from generation_runs run
        where run.manager_id = ${managerId}::uuid
          and run.pdf_template = rotation.template
      ) asc nulls first,
      rotation.position asc
    limit 1
  `;
  const rotated = String(templateRows[0]?.template ?? "");
  return {
    promptTemplate,
    pdfTemplate: isPdfTemplate(rotated) ? rotated : "qts-standard",
    promptId,
  };
}
