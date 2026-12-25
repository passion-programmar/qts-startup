import type { Metadata } from "next";
import { asc } from "drizzle-orm";
import { redirect } from "next/navigation";
import { categories } from "@/db/schema";
import { PageHeader } from "@/app/ui/page-header";
import { CandidateCreateForm } from "@/app/users/candidate-form";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { managerCanUseDjinni } from "@/server/users/djinni-access";

export const instant = false;

export const metadata: Metadata = {
  title: "Add candidate | QTS",
};

// A Manager adds a candidate on this page; other roles add staff from the People page.
export default async function NewCandidatePage() {
  const actor = await getCurrentUser();
  if (!actor) redirect("/login");
  if (actor.role !== "manager") redirect("/users");

  const [candidateCategories, djinniEnabled] = await Promise.all([
    db
      .select({ id: categories.id, name: categories.name, color: categories.color, isDefault: categories.isDefault })
      .from(categories)
      .orderBy(asc(categories.name)),
    managerCanUseDjinni(actor.id),
  ]);

  return (
    <main className="py-1">
      <PageHeader
        back={{ href: "/users", label: "Candidates" }}
        title="Add New candidate"
      />
      <CandidateCreateForm categories={candidateCategories} djinniEnabled={djinniEnabled} />
    </main>
  );
}
