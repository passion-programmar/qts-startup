import type { Metadata } from "next";
import { eq } from "drizzle-orm";
import { KeyRound, LockKeyhole, MailCheck, Send } from "lucide-react";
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
import { Card, CardHeader, Section } from "@/app/ui/card";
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
    // (2026-12-24) Centred and narrower, in two columns: the photo card on the left, Sign-in and Apply on
    // the right; a little wider on big screens (2xl). Apply is the Manager's only (Super Admin and Admin never apply).
    <main className="mx-auto w-full max-w-[1100px] space-y-5 py-1 2xl:max-w-[1360px]">
      <PageHeader title="My profile" />

      <div className="grid items-start gap-5 lg:grid-cols-[260px_minmax(0,1fr)] 2xl:grid-cols-[300px_minmax(0,1fr)]">
        <Card className="lg:sticky lg:top-[calc(var(--header-height)+1.25rem)]">
          <AvatarForm
            avatarVersion={user.avatarVersion ?? null}
            displayName={user.displayName}
            loginName={user.loginName}
            role={roleLabels[user.role]}
            userId={user.id}
          />
        </Card>

        <div className="min-w-0 space-y-5">
          <Card>
            <CardHeader
              className="mb-5 border-b border-line-soft pb-4"
              description="Your name and password for QTS and the extension."
              icon={<KeyRound />}
              title="Sign-in"
            />
            <ProfileForm displayName={user.displayName} savedPassword={openLoginPassword(account?.loginPassword)} />
          </Card>

          {user.role === "manager" && (
            <Card>
              <CardHeader
                className="mb-5 border-b border-line-soft pb-4"
                description="Used only by Apply, for your candidates' job-site accounts."
                icon={<Send />}
                title="Apply"
              />
              <div className="space-y-6">
                <Section
                  description={(
                    <span title="The one password for your candidates' accounts on job sites. Apply fills it on sign-in and create-account pages (with the candidate's email); you click Sign in or Create account yourself.">
                      <LockKeyhole aria-hidden="true" className="mr-1 inline size-3.5 align-[-2px]" />
                      One password for every candidate&apos;s job-site account. Apply types it in; you click Sign in yourself.
                    </span>
                  )}
                  title="Site account password"
                >
                  <SiteAccountPasswordForm savedPassword={decryptSiteAccountPassword(siteAccount?.password)} />
                </Section>
                <Section
                  description={(
                    <span title="A Gmail made only for QTS (not your everyday mail). Your candidates' mailboxes forward code mails to it; when a job site asks for a code or a link sent by email, Apply reads it from here, types the code or opens the link. QTS keeps no mail.">
                      <MailCheck aria-hidden="true" className="mr-1 inline size-3.5 align-[-2px]" />
                      A Gmail only for QTS. Candidates&apos; code mails forward here, and Apply reads the codes and links.
                    </span>
                  )}
                  title="Verification mailbox"
                >
                  <VerificationMailboxForm
                    address={siteAccount?.mailAddress ?? null}
                    host={siteAccount?.mailHost ?? null}
                    savedPassword={siteAccount?.mailAddress ? openMailboxPassword(siteAccount.mailPassword) : null}
                  />
                </Section>
              </div>
            </Card>
          )}
        </div>
      </div>
    </main>
  );
}
