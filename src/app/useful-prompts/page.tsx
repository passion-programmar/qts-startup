import { redirect } from "next/navigation";
import { PageHeader } from "@/app/ui/page-header";
import { UsefulPromptsLibrary } from "@/app/useful-prompts/useful-prompt-forms";
import { requireUser } from "@/lib/session";
import { listUsefulPrompts } from "@/server/useful-prompts/useful-prompts";

export const instant = false;

// 2026-12-10 layout: the Manager's own categories on the left, prompt and note cards on the right.
export default async function UsefulPromptsPage() {
  const currentUser = await requireUser();
  if (currentUser.role !== "manager") redirect("/");
  const { prompts, categories } = await listUsefulPrompts(currentUser.id);

  return (
    <main className="min-w-0 py-1 text-fg">
      <PageHeader title="Useful prompts" />
      <UsefulPromptsLibrary categories={categories} prompts={prompts} />
    </main>
  );
}
