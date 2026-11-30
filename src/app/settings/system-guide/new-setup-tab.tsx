import { ClipboardList, Cloud, Database, Flag, Puzzle, ShieldCheck, Split } from "lucide-react";
import type { ReactNode } from "react";
import { Card, CardHeader } from "@/app/ui/card";
import { CopyCommand } from "./copy-command";
import { Arrow, Code, Node, Note, Step } from "./guide-parts";

// "New setup": step by step, a second, separate QTS on a new Vercel project and a new Neon
// database, with an extension that signs in to it. The steps are numbered straight through, so a
// step can be named ("I'm at step 14"). Written 2026-11-30.

export const RUNTIME_ROLE_SQL = `-- Run once in the Neon SQL editor, signed in as neondb_owner.
-- Choose a new strong password; it goes only into Vercel's DATABASE_URL.
CREATE ROLE qts_runtime LOGIN PASSWORD 'choose-a-strong-password';
GRANT USAGE ON SCHEMA public TO qts_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO qts_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO qts_runtime;
-- Tables and sequences that later migrations create get the same rights by themselves:
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO qts_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO qts_runtime;`;

const NEW_AUTH_SECRET = `node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"`;

const LOCAL_DATABASE_LINES = `# DATABASE_URL=…   (the old database: keep the line, with # in front)
DATABASE_URL=postgresql://neondb_owner:PASSWORD@ep-…-pooler.….neon.tech/neondb?sslmode=require`;

const RUNTIME_ADDRESS = "postgresql://qts_runtime:PASSWORD-FROM-STEP-3@ep-…-pooler.….neon.tech/neondb?sslmode=require";

/** A part of the setup: its own card, with the steps inside. */
function Part({ number, title, description, icon, children }: { number: number; title: string; description: string; icon: ReactNode; children: ReactNode }) {
  return (
    <Card>
      <CardHeader description={description} icon={icon} title={`Part ${number} · ${title}`} />
      <div className="mt-5">{children}</div>
    </Card>
  );
}

/** Which of the two ways a step belongs to. */
function Way({ label, tone }: { label: string; tone: "a" | "b" }) {
  return (
    <p className={`mb-3 inline-flex rounded-md px-2 py-0.5 text-[11px] font-bold uppercase tracking-wider ${tone === "a" ? "bg-slate-100 text-slate-700" : "bg-emerald-100 text-emerald-800"}`}>
      {label}
    </p>
  );
}

const VERCEL_VARIABLES: { name: string; value: ReactNode }[] = [
  { name: "DATABASE_URL", value: <>The <b>qts_runtime</b> address from step 4. Never the neondb_owner one.</> },
  { name: "AUTH_SECRET", value: <><b>B (copy):</b> exactly today&apos;s value, from your password manager or <Code>.env.local</Code>. <b>A (empty):</b> a new one, made with the command below.</> },
  { name: "GEMINI_API_KEYS", value: "The Gemini keys, with commas between them." },
  { name: "GROQ_API_KEYS", value: "The Groq keys, with commas between them." },
  { name: "NEON_API_KEY", value: "For Database usage: Neon → organization Settings → API keys (a key for the new project only is enough)." },
  { name: "NEON_PROJECT_ID", value: "For Database usage: the new Neon project → Settings → General." },
];

export function NewSetupTab() {
  return (
    <div className="space-y-5">
      <Card>
        <CardHeader
          description="A second, separate QTS: its own website on a new Vercel project, its own Neon database, and an extension that signs in to it. Do the steps in order. Each one says where you do it."
          icon={<ClipboardList />}
          title="Set up QTS on a new Vercel and Neon"
        />
        <div className="mt-4 grid gap-1 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)] lg:items-stretch">
          <Node lines={["Steps 1–4", "New project, its users"]} title="1 · Neon" tone="db" />
          <Arrow />
          <Node lines={["Steps 5–7", "Empty, or a copy of today's"]} title="2 · Data" tone="db" />
          <Arrow />
          <Node lines={["Steps 8–12", "New project, variables"]} title="3 · Vercel" tone="web" />
          <Arrow />
          <Node lines={["Steps 13–15", "Health, sign-in, settings"]} title="4 · Check" tone="web" />
          <Arrow />
          <Node lines={["Steps 16–21", "A zip for the new site"]} title="5 · Extension" tone="ext" />
          <Arrow />
          <Node lines={["Steps 22–25", "Old site, migrations, backups"]} title="6 · After" tone="git" />
        </div>

        <div className="mt-6 grid gap-6 lg:grid-cols-2">
          <div>
            <h3 className="text-sm font-semibold text-fg">You need</h3>
            <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[13px] leading-6 text-fg-soft">
              <li>A <b>Neon</b> account and a <b>Vercel</b> account. The free plans are enough.</li>
              <li>A GitHub account that can see <b>passion-programmar/qts-startup</b>, linked to that Vercel account. Vercel builds the site from it.</li>
              <li>This PC with the project folder, <Code>npm install</Code> done, and <Code>.env.local</Code>.</li>
              <li>The Gemini and Groq keys for the new site.</li>
              <li>A password manager for the new addresses and passwords. Never paste them in chat, commits or screenshots.</li>
            </ul>
          </div>
          <div>
            <h3 className="text-sm font-semibold text-fg">Choose one way before step 5</h3>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <Node lines={["A fresh QTS: only a Super Admin and the default prompts", "Managers, candidates and categories are made again on People and Categories"]} title="A · Empty" tone="pc" />
              <Node lines={["Everything as it is today: users and passwords, candidates, jobs, bids, interviews, answers, prompts, settings", "Needs today's AUTH_SECRET"]} title="B · Copy of today's data" tone="db" />
            </div>
          </div>
        </div>
      </Card>

      <Part description="Done in the Neon console (console.neon.tech) and its SQL editor." icon={<Database />} number={1} title="Neon: the new database">
        <ol className="space-y-6">
          <Step number={1} title="Make the project">
            <p>Neon → <b>New project</b>. Name it, for example <b>qts-2</b>. Postgres version <b>18</b> (QTS runs on 18 today). Region <b>AWS US East 2 (Ohio)</b>, like today&apos;s database, close to Vercel&apos;s servers.</p>
          </Step>
          <Step number={2} title="Copy the owner's two addresses">
            <p>The project → <b>Connect</b> → role <b>neondb_owner</b>, database <b>neondb</b>. Copy the address twice:</p>
            <ul className="list-disc space-y-1 pl-5">
              <li><b>Connection pooling on</b> (the host has <Code>-pooler</Code>): for this PC, steps 5 and 7.</li>
              <li><b>Connection pooling off</b> (direct): only for copying data, step 5 of way B.</li>
            </ul>
            <p>Save both in your password manager.</p>
          </Step>
          <Step number={3} title="Make the live site's own user">
            <p>The project → <b>SQL Editor</b> → paste this, put in a new password, <b>Run</b>. Use a long password of letters and digits only, so it fits in an address as it is.</p>
            <CopyCommand label="Neon SQL editor" text={RUNTIME_ROLE_SQL} />
          </Step>
          <Step number={4} title="Write the live site's address">
            <p>Take the pooled owner address from step 2 and change only the user and the password:</p>
            <CopyCommand text={RUNTIME_ADDRESS} />
            <p>This is Vercel&apos;s DATABASE_URL in step 9. Save it in your password manager.</p>
          </Step>
        </ol>
      </Part>

      <Part description="Do A or B, not both. Both end with this PC pointing at the new database." icon={<Split />} number={2} title="Data: empty or a copy">
        <div className="grid gap-8 lg:grid-cols-2">
          <div>
            <Way label="A · Empty" tone="a" />
            <ol className="space-y-6">
              <Step number={5} title="Point this PC at the new database">
                <p>In <Code>.env.local</Code>, put <Code>#</Code> in front of today&apos;s DATABASE_URL line, and add the pooled owner address from step 2:</p>
                <CopyCommand text={LOCAL_DATABASE_LINES} />
              </Step>
              <Step number={6} title="Make the tables">
                <CopyCommand text="npm run db:migrate" />
              </Step>
              <Step number={7} title="First Super Admin and the default prompts">
                <p>In <Code>.env.local</Code> set SUPER_ADMIN_DISPLAY_NAME, SUPER_ADMIN_LOGIN_NAME and SUPER_ADMIN_PASSWORD, then:</p>
                <CopyCommand text={"npm run db:seed:super-admin\nnpm run db:seed:prompts"} />
                <p>Once the site is up (step 14), the Super Admin makes the Admins, Managers and categories.</p>
              </Step>
            </ol>
          </div>
          <div>
            <Way label="B · Copy of today's data" tone="b" />
            <ol className="space-y-6">
              <Step number={5} title="Two GitHub secrets">
                <p>github.com → <b>passion-programmar/qts-startup</b> → Settings → Secrets and variables → <b>Actions</b>:</p>
                <ul className="list-disc space-y-1 pl-5">
                  <li><Code>BACKUP_SOURCE_DATABASE_URL</Code>: today&apos;s database, neondb_owner, pooling off.</li>
                  <li><Code>BACKUP_TARGET_DATABASE_URL</Code>: the new database, the direct address from step 2.</li>
                </ul>
                <Note tone="warn">GitHub never shows a secret again. If these two already hold the standby copy&apos;s addresses, make sure they are in your password manager: step 24 puts them back.</Note>
              </Step>
              <Step number={6} title="Copy">
                <p>Moving for good? Turn every Chrome&apos;s modes off first, so nothing is written after the copy.</p>
                <p>GitHub → <b>Actions</b> → <b>Database standby copy</b> → <b>Run workflow</b>. A green tick means the tables, users, jobs and bids match in both.</p>
              </Step>
              <Step number={7} title="Point this PC at the new database">
                <p>In <Code>.env.local</Code>, the same change as in A (step 5), then:</p>
                <CopyCommand text="npm run db:migrate" />
                <p>It should apply nothing new: the copy already has every table.</p>
              </Step>
            </ol>
          </div>
        </div>
      </Part>

      <Part description="Done on vercel.com, signed in to the new Vercel account." icon={<Cloud />} number={3} title="Vercel: the new site">
        <ol className="space-y-6">
          <Step number={8} title="Import the code">
            <p>Vercel → <b>Add New</b> → <b>Project</b> → Import <b>passion-programmar/qts-startup</b>. The project name becomes the address: <b>qts-2</b> → <Code>qts-2.vercel.app</Code>. Vercel finds Next.js by itself: leave the build settings as they are.</p>
            <p>The repository is not listed? Connect the GitHub account that can see it (Vercel asks for GitHub access).</p>
          </Step>
          <Step number={9} title="Environment variables, before Deploy">
            <p>On the same screen open <b>Environment Variables</b> and add these. Mark the secret ones <b>Sensitive</b> where Vercel offers it.</p>
            <div className="overflow-x-auto rounded-xl border border-line">
              <table className="w-full min-w-[560px] border-collapse text-left text-[13px]">
                <tbody className="divide-y divide-line">
                  {VERCEL_VARIABLES.map((variable) => (
                    <tr className="align-top" key={variable.name}>
                      <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[12.5px] font-semibold text-fg">{variable.name}</td>
                      <td className="px-3 py-2.5 text-fg-soft">{variable.value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <CopyCommand label="A new AUTH_SECRET (way A only)" text={NEW_AUTH_SECRET} />
            <Note tone="warn">Two QTS sites using the same AI keys share Google&apos;s and Groq&apos;s limits, but each counts only its own calls. If both stay in use, give each site its own keys.</Note>
            <p>The optional ones are on the <b>Environment variables</b> tab of this guide.</p>
          </Step>
          <Step number={10} title="Deploy">
            <p>Click <b>Deploy</b>. It is usually <b>Ready</b> in 1–2 minutes. If the build is red, open its log: most often a variable is missing (Settings → Environment Variables, then Deployments → Redeploy).</p>
          </Step>
          <Step number={11} title="Only main builds">
            <p>Settings → <b>Environments</b> → Production: the branch is <b>main</b> (on older screens: Settings → Git → Production Branch). <Code>vercel.json</Code> already turns every other branch off, so there are no Preview builds.</p>
          </Step>
          <Step number={12} title="Write down the site's address">
            <p>Settings → <b>Domains</b>: <Code>https://&lt;name&gt;.vercel.app</Code>. Use this address in every step below. Never use the long address of a single deployment: Vercel protects those, so the extension cannot reach them.</p>
            <Note>Keep the .vercel.app address rather than your own domain: while applying, the extension never signs a Chrome out of .vercel.app sites.</Note>
          </Step>
        </ol>
      </Part>

      <Part description="On the new site, before any Chrome uses it." icon={<ShieldCheck />} number={4} title="Check the new site">
        <ol className="space-y-6">
          <Step number={13} title="It answers">
            <p>Open <Code>https://&lt;name&gt;.vercel.app/api/extension/auth/health</Code>: it shows <Code>{`{"success":true}`}</Code>.</p>
          </Step>
          <Step number={14} title="Sign in">
            <p>Open <Code>https://&lt;name&gt;.vercel.app/login</Code> and sign in as Super Admin: way B with today&apos;s user name and password, way A with the ones from step 7.</p>
          </Step>
          <Step number={15} title="All settings OK">
            <p>System guide → <b>Environment variables</b> shows <b>All settings OK</b>, and DATABASE_URL shows <b>role qts_runtime</b>. A red line says what to fix; after fixing it on Vercel: Deployments → <b>Redeploy</b>.</p>
          </Step>
        </ol>
      </Part>

      <Part description="The extension's Hosting address is written into its zip, so the new site needs its own zip." icon={<Puzzle />} number={5} title="Extension: sign in to the new site">
        <ol className="space-y-6">
          <Step number={16} title="Build a zip for the new site">
            <p>On this PC, in the project folder:</p>
            <CopyCommand text="npm run build:extension -- --server=https://<name>.vercel.app" />
            <p>It makes <Code>dist/qts-extension-&lt;version&gt;-&lt;name&gt;.vercel.app.zip</Code>. The last line it prints names the address inside the zip: check it.</p>
          </Step>
          <Step number={17} title="Unzip it to its own folder">
            <p>For example <Code>Documents\QTS-&lt;name&gt;</Code>. Chrome runs the extension from this folder, so keep it there.</p>
          </Step>
          <Step number={18} title="Load it in Chrome">
            <p><Code>chrome://extensions</Code> → <b>Developer mode</b> on → <b>Load unpacked</b> → choose the folder.</p>
            <Note tone="warn">One QTS per Chrome. In a Chrome that already has QTS for the other site, Remove that one first, or use another Chrome profile.</Note>
          </Step>
          <Step number={19} title="Sign in on the panel">
            <p><b>Alt+Q</b> → <b>Hosting</b> (in this zip, Hosting is the new site) → user name and password.</p>
          </Step>
          <Step number={20} title="The résumé folder">
            <p>The first Generation or Apply asks for it: choose <Code>Downloads\QTS_Resume</Code>.</p>
          </Step>
          <Step number={21} title="ChatGPT and the email codes">
            <p>Sign in to chatgpt.com in this Chrome: Generation and Apply use it. Each Manager checks My profile → <b>Verification mailbox</b>: way B keeps it (same AUTH_SECRET), way A sets it again.</p>
          </Step>
        </ol>
      </Part>

      <Part description="So the two sites never get in each other's way." icon={<Flag />} number={6} title="After the setup">
        <ol className="space-y-6">
          <Step number={22} title="Moving for good: stop the old site">
            <p>The old Vercel project → Settings → Git → <b>Disconnect</b>, so a push no longer builds it. Remove the old QTS from every Chrome. Keep the old Neon project at least a week before you delete it.</p>
          </Step>
          <Step number={23} title="Keeping both: migrate both">
            <p>Every push to main builds <b>both</b> sites. Before a push with new migrations, run <Code>npm run db:migrate</Code> once for each database (change the DATABASE_URL line in <Code>.env.local</Code> between the two runs).</p>
          </Step>
          <Step number={24} title="The standby copy">
            <p>GitHub secrets: <Code>BACKUP_SOURCE_DATABASE_URL</Code> = the database the live site uses now, <Code>BACKUP_TARGET_DATABASE_URL</Code> = its standby (put back the values you saved in step 5 of way B). See Deploy → Standby database.</p>
          </Step>
          <Step number={25} title="Every later extension zip">
            <p>Build it with <Code>--server=https://&lt;name&gt;.vercel.app</Code> again. Without it, the zip signs in to qts-job-system.vercel.app.</p>
          </Step>
        </ol>
      </Part>
    </div>
  );
}
