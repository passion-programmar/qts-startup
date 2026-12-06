import type { Metadata } from "next";
import { eq } from "drizzle-orm";
import { KeyRound, LockKeyhole, MailCheck } from "lucide-react";
import { redirect } from "next/navigation";
import { AvatarForm } from "@/app/profile/avatar-form";
import { ProfileForm } from "@/app/profile/profile-form";
import { SiteAccountPasswordForm } from "@/app/profile/site-account-password-form";
import { VerificationMailboxForm } from "@/app/profile/verification-mailbox-form";
import { users } from "@/db/schema";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { decryptSiteAccountPassword } from "@/server/apply/site-account-password";
import { openMailboxPassword } from "@/server/apply/verification-mailbox";
import { openLoginPassword } from "@/server/users/login-password";
import { Badge } from "@/app/ui/badge";
import { Card, CardHeader } from "@/app/ui/card";
import { PageHeader } from "@/app/ui/page-header";

export const instant = false;

export const metadata: Metadata = {
  title: "My profile | QTS",
};

const roleLabels = { super_admin: "Super Admin", admin: "Admin", manager: "Manager" } as const;

export default async function ProfilePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // Reusable answers have their own page now (Answers). The person's own saved passwords show as dots
  // in their boxes (eye to read them); only ever their own here.
  const [account] = await db
    .select({
      loginPassword: users.loginPasswordSealed,
      password: users.siteAccountPassword,
      mailAddress: users.verificationMailAddress,
      mailHost: users.verificationMailHost,
      mailPassword: users.verificationMailPassword,
    })
    .from(users)
    .where(eq(users.id, user.id))
    .limit(1);
  const siteAccount = user.role === "manager" ? account : undefined;

  return (
    <main className="space-y-5 py-1">
      <PageHeader title="My profile" />

      <Card className="flex items-center gap-4">
        <AvatarForm avatarVersion={user.avatarVersion ?? null} displayName={user.displayName} loginName={user.loginName} userId={user.id} />
        <Badge className="ml-auto" tone="primary">{roleLabels[user.role]}</Badge>
      </Card>

      <Card>
        <CardHeader className="mb-6 border-b border-line-soft pb-4" icon={<KeyRound />} title="Sign-in details" />
        <ProfileForm displayName={user.displayName} loginName={user.loginName} savedPassword={openLoginPassword(account?.loginPassword)} />
      </Card>

      {user.role === "manager" && (
        <Card>
          <CardHeader
            className="mb-6 border-b border-line-soft pb-4"
            description={<>The one password for your candidates&apos; accounts on job sites. Apply fills it on sign-in and create-account pages (with the candidate&apos;s email); you click Sign in or Create account yourself.</>}
            icon={<LockKeyhole />}
            title="Site account password"
          />
          <SiteAccountPasswordForm savedPassword={decryptSiteAccountPassword(siteAccount?.password)} />
        </Card>
      )}

      {user.role === "manager" && (
        <Card>
          <CardHeader
            className="mb-6 border-b border-line-soft pb-4"
            description={<>A Gmail made only for QTS (not your everyday mail). Your candidates&apos; mailboxes forward code mails to it; when a job site asks for a code or a link sent by email, Apply reads it from here, types the code or opens the link. QTS keeps no mail.</>}
            icon={<MailCheck />}
            title="Verification mailbox"
          />
          <VerificationMailboxForm
            address={siteAccount?.mailAddress ?? null}
            host={siteAccount?.mailHost ?? null}
            savedPassword={siteAccount?.mailAddress ? openMailboxPassword(siteAccount.mailPassword) : null}
          />
        </Card>
      )}
    </main>
  );
}
