import "server-only";

import { neonSql } from "@/lib/db";
import { defaultPdfTemplate, isPdfTemplate, pdfTemplateValues, type PdfTemplate } from "@/server/pdf/pdf-templates";
import { pdfTemplateOrderSettingKey, pdfTemplateRotationSettingKey, pdfTemplatesInNumberOrder } from "@/server/pdf/template-rotation";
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
 * The prompt is the Manager's own active prompt they used longest ago (a new one first), or Super
 * Admin's default prompt when they have none. Prompts the Manager switched off (inactive_prompts,
 * 2026-12-20) are never used; when all of theirs are off, Generation stops and says so. The template goes through the Manager's template
 * order that Super Admin set, one after another (all templates by number when none is set). Both
 * are read from the Manager's past Generation runs, which record what each used.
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
      and not exists (select 1 from inactive_prompts off where off.prompt_group_id = prompts.prompt_group_id)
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
      and not exists (select 1 from inactive_prompts off where off.prompt_group_id = prompt.prompt_group_id)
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
  // None active: if the Manager has prompts of their own (all switched off), Generation stops rather
  // than fall back to the default (the Manager's choice, 2026-12-20).
  if (!selectedPromptId && ownRows.length === 0) {
    const [own] = await neonSql`
      select 1 from prompts
      where owner_manager_id = ${managerId}::uuid
        and provider = 'openai'
        and purpose = 'document_generation'
        and archived_at is null
      limit 1
    `;
    if (own) {
      throw new MissingDocumentPromptError(
        "All your prompts are inactive. Turn on at least one on the Prompts page, then start Generation again.",
      );
    }
  }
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
      "You have no prompts and there is no default prompt. Add a prompt on the Prompts page, or ask your Super Admin to set a default.",
    );
  }

  // The template rotation in Super Admin's order (template-rotation.ts, 2026-12-10), one read: the
  // Manager's saved order, else every template not switched off in template-number order. The next
  // template is the one after the last this prompt used (each prompt takes its own turn, 2026-11-30:
  // with one shared turn, two prompts over an even number of templates always met the same
  // templates), else after the Manager's last one; after the last in the order, the first again.
  const templateRows = await neonSql`
    with saved as (
      select (select value -> ${managerId}::text from settings where key = ${pdfTemplateOrderSettingKey}) as list,
        coalesce((select value -> ${managerId}::text from settings where key = ${pdfTemplateRotationSettingKey}), '[]'::jsonb) as off
    ),
    explicit as (
      select item.template, min(item.position) as position
      from saved, jsonb_array_elements_text(case when jsonb_typeof(saved.list) = 'array' then saved.list else '[]'::jsonb end)
        with ordinality as item(template, position)
      where item.template = any(${[...pdfTemplateValues]}::text[])
      group by item.template
    ),
    rotation as (
      select template, position from explicit
      union all
      select fallback.template, fallback.position
      from unnest(${pdfTemplatesInNumberOrder}::text[]) with ordinality as fallback(template, position), saved
      where not exists (select 1 from explicit)
        and not (jsonb_typeof(saved.off) = 'array' and saved.off @> jsonb_build_array(fallback.template))
    ),
    last_used as (
      select rotation.position
      from generation_runs run
      join rotation on rotation.template = run.pdf_template
      left join prompts used on used.id = run.prompt_id
      where run.manager_id = ${managerId}::uuid
      order by (used.prompt_group_id is not distinct from
          (select chosen.prompt_group_id from prompts chosen where chosen.id = ${promptId}::uuid)) desc,
        run.created_at desc
      limit 1
    )
    select template
    from rotation
    order by (rotation.position <= coalesce((select position from last_used), 0)) asc, rotation.position asc
    limit 1
  `;
  const rotated = String(templateRows[0]?.template ?? "");
  return {
    promptTemplate,
    pdfTemplate: isPdfTemplate(rotated) ? rotated : defaultPdfTemplate,
    promptId,
  };
}
