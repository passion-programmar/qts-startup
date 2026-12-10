import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PdfWorkspace } from "@/app/pdf/pdf-workspace";
import { requireUser } from "@/lib/session";
import { loadTemplateStyles } from "@/server/pdf/template-styles";

export const instant = false;

export const metadata: Metadata = {
  title: "Resume",
};

export default async function PdfPage() {
  const currentUser = await requireUser();
  // Super Admin only (2026-12-10): the styles saved here are used by every Manager's Generation.
  if (currentUser.role !== "super_admin") redirect("/");
  // The saved template styles: the layout settings start from them.
  const savedStyles = await loadTemplateStyles();
  return (
    <PdfWorkspace managerName={currentUser.displayName} savedStyles={savedStyles} />
  );
}
