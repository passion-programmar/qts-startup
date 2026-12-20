import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { redirect } from "next/navigation";
import { PageHeader } from "@/app/ui/page-header";
import { DeleteManagerPromptForm, ManagerPromptForm, ManagerPromptStatusForm } from "@/app/prompts/prompt-forms";
import { groupVersions } from "@/app/prompts/prompt-groups";
import { PromptCards } from "@/app/prompts/prompt-cards";
import { PromptVersionPicker } from "@/app/settings/prompt-forms";
import { inactivePrompts, prompts } from "@/db/schema";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/session";

export const instant = false;

export default async function ManagerPromptsPage() {
  const currentUser = await requireUser();
  if (currentUser.role !== "manager") redirect("/");

  const [versionRows, defaultRows, inactiveRows] = await Promise.all([
    // Every version of this Manager's own prompts, oldest prompt first, newest version first.
    db
      .select({
        id: prompts.id,
        promptGroupId: prompts.promptGroupId,
        name: prompts.name,
        promptTemplate: prompts.promptTemplate,
        version: prompts.version,
        isActive: prompts.isActive,
        createdAt: prompts.createdAt,
      })
      .from(prompts)
      .where(and(
        eq(prompts.ownerManagerId, currentUser.id),
        eq(prompts.purpose, "document_generation"),
        isNull(prompts.archivedAt),
      ))
      .orderBy(desc(prompts.version)),
    db
      .select({ name: prompts.name, version: prompts.version, promptTemplate: prompts.promptTemplate })
      .from(prompts)
      .where(and(
        isNull(prompts.ownerManagerId),
        eq(prompts.provider, "openai"),
        eq(prompts.purpose, "document_generation"),
        eq(prompts.isActive, true),
        eq(prompts.isDefault, true),
      ))
      .orderBy(asc(prompts.createdAt))
      .limit(1),
    // The prompts this Manager switched off (Generation skips them).
    db
      .select({ promptGroupId: inactivePrompts.promptGroupId })
      .from(inactivePrompts)
      .where(eq(inactivePrompts.managerId, currentUser.id)),
  ]);

  const inactive = new Set(inactiveRows.map((row) => row.promptGroupId));
  const myPrompts = groupVersions(versionRows).map((prompt) => ({ ...prompt, active: !inactive.has(prompt.promptGroupId) }));
  const activeCount = myPrompts.filter((prompt) => prompt.active).length;
  const defaultPrompt = defaultRows[0];

  return (
      <main className="space-y-6 py-1 text-fg">
          <PageHeader
            title="Prompts"
          />

          {myPrompts.length > 0 && activeCount === 0 && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
              All your prompts are inactive, so Generation will stop. Set at least one prompt to Active.
            </p>
          )}

          <PromptCards
            create={<ManagerPromptForm />}
            tabs={myPrompts.map((prompt) => ({
              id: prompt.promptGroupId,
              label: prompt.name,
              meta: `${prompt.active ? "🟢 Active" : "⚪ Inactive"} · Version ${prompt.version} in use`,
              preview: prompt.promptTemplate.slice(0, 200),
              content: (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h2 className="text-sm font-semibold text-slate-800">{prompt.name}</h2>
                      <p className="mt-1 text-[11px] text-slate-500">Version {prompt.version} in use</p>
                    </div>
                    <div className="flex items-start gap-2">
                      {/* Keyed by the status so the switch shows the saved state after a change. */}
                      <ManagerPromptStatusForm active={prompt.active} key={String(prompt.active)} promptGroupId={prompt.promptGroupId} />
                      <DeleteManagerPromptForm name={prompt.name} promptGroupId={prompt.promptGroupId} />
                    </div>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    {prompt.active
                      ? "Active: Generation uses this prompt in its rotation."
                      : "Inactive: Generation does not use this prompt until you set it to Active."}
                  </p>
                  {/* Keyed by the active version so the form resets when another version is put in use. */}
                  <ManagerPromptForm
                    key={prompt.activeId}
                    name={prompt.name}
                    promptGroupId={prompt.promptGroupId}
                    promptTemplate={prompt.promptTemplate}
                  />
                  {prompt.versions.length > 1 && <PromptVersionPicker versions={prompt.versions} />}
                </div>
              ),
            }))}
            trailing={[{
              id: "default",
              label: "Default prompt",
              meta: defaultPrompt
                ? `Super Admin · ${myPrompts.length > 0 ? "not used while you have your own" : "in use now"}`
                : "Not set by Super Admin",
              preview: defaultPrompt?.promptTemplate.slice(0, 200),
              content: (
                <>
                  <h2 className="text-sm font-semibold text-slate-800">Default prompt</h2>
                  {defaultPrompt ? (
                    <>
                      <p className="mt-1 text-xs text-slate-500">
                        {defaultPrompt.name} · Version {defaultPrompt.version} · set by Super Admin.
                        {myPrompts.length > 0 ? " Not used while you have prompts of your own." : " Used for all your jobs now."}
                      </p>
                      <pre className="mt-4 max-h-[60vh] overflow-auto whitespace-pre-wrap rounded-lg border border-slate-200 bg-slate-50 p-4 font-mono text-xs leading-5 text-slate-700">
                        {defaultPrompt.promptTemplate}
                      </pre>
                    </>
                  ) : (
                    <p className="mt-1 text-xs text-amber-700">
                      Super Admin has not set a default prompt. Add a prompt of your own before starting Generation.
                    </p>
                  )}
                </>
              ),
            }]}
          />
      </main>
  );
}
