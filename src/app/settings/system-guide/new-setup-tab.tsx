import { ClipboardList, Cloud, Database, Flag, FolderGit2, Laptop, Puzzle, Settings2, ShieldCheck, Split, UserPlus } from "lucide-react";
import type { ReactNode } from "react";
import { Card, CardHeader } from "@/app/ui/card";
import { CopyCommand } from "./copy-command";
import { Arrow, Code, Node, Note, Step } from "./guide-parts";

// "New setup": everything needed to run QTS from nothing. Accounts and programs, the code cloned
// from GitHub, a new Neon database, a new Vercel project, the first settings on the site, and an
// extension that signs in to it. The steps are numbered straight through, so a step can be named
// ("I'm at step 14"). Written 2026-11-30, made complete from scratch 2026-12-09.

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

const CHECK_PROGRAMS = `node -v
npm -v
git --version`;

const CLONE = `cd $HOME\\Documents
git clone https://github.com/passion-programmar/qts-startup.git qts-job-system
cd qts-job-system
git checkout main`;

const OWN_REPOSITORY = `git remote add mine https://github.com/<your-account>/<your-repository>.git
git push mine main`;

const LOCAL_ENV = `# Filled in step 12:
DATABASE_URL=
# A new value, from the command below:
AUTH_SECRET=
SUPER_ADMIN_DISPLAY_NAME=Super Admin
SUPER_ADMIN_LOGIN_NAME=superadmin
# A strong password, only for step 14; delete it after:
SUPER_ADMIN_PASSWORD=
PDF_CHROME_EXECUTABLE_PATH=C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe
# Leave GEMINI_API_KEYS, GROQ_API_KEYS and OPENAI_API_KEY empty here: AI is called only from Vercel.`;

const LOCAL_DATABASE_LINES = `# DATABASE_URL=…   (an old database, if there was one: keep the line, with # in front)
DATABASE_URL=postgresql://neondb_owner:PASSWORD@ep-…-pooler.….neon.tech/neondb?sslmode=require`;

const RUNTIME_ADDRESS = "postgresql://qts_runtime:PASSWORD-FROM-STEP-10@ep-…-pooler.….neon.tech/neondb?sslmode=require";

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

/** A two-column table: a name and what to do with it. */
function Table({ rows, wide = false }: { rows: { name: string; value: ReactNode }[]; wide?: boolean }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-line">
      <table className={`w-full border-collapse text-left text-[13px] ${wide ? "min-w-[640px]" : "min-w-[560px]"}`}>
        <tbody className="divide-y divide-line">
          {rows.map((row) => (
            <tr className="align-top" key={row.name}>
              <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[12.5px] font-semibold text-fg">{row.name}</td>
              <td className="px-3 py-2.5 text-fg-soft">{row.value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const ACCOUNTS: { name: string; value: ReactNode }[] = [
  { name: "GitHub", value: <>github.com. Holds the code. Vercel builds the site from a GitHub repository, and GitHub Actions runs the weekly standby database copy.</> },
  { name: "Vercel", value: <>vercel.com, the free <b>Hobby</b> plan. Sign up <b>with GitHub</b>, so Vercel can see your repositories. Runs the website.</> },
  { name: "Neon", value: <>console.neon.tech, the <b>Free</b> plan. The Postgres database.</> },
  { name: "Google AI Studio", value: <>aistudio.google.com → <b>Get API key</b>. The Gemini keys (Get JD checks, Ask AI, Auto Apply with AI APIs). Google&apos;s limits are per Google Cloud project, so keys in different projects give more room than several keys in one.</> },
  { name: "Groq", value: <>console.groq.com → <b>API Keys</b>. The Groq keys (Ask AI first, Get JD last).</> },
  { name: "ChatGPT", value: <>chatgpt.com. Every Chrome that runs Generation or Apply with ChatGPT is signed in to it. No API key: QTS uses the website.</> },
  { name: "Password manager", value: <>For every address, key and password below. Never paste them in chat, commits or screenshots.</> },
];

const VERCEL_VARIABLES: { name: string; value: ReactNode }[] = [
  { name: "DATABASE_URL", value: <>The <b>qts_runtime</b> address from step 11. Never the neondb_owner one.</> },
  { name: "AUTH_SECRET", value: <><b>A (empty):</b> a new one, made with the command below (it may be the same as in <Code>.env.local</Code>). <b>B (copy):</b> exactly today&apos;s value, or every saved password becomes unreadable.</> },
  { name: "GEMINI_API_KEYS", value: "The Gemini keys from step 3, with commas between them and no spaces." },
  { name: "GROQ_API_KEYS", value: "The Groq keys from step 3, with commas between them." },
  { name: "NEON_API_KEY", value: "Optional, for Database usage: Neon → organization Settings → API keys (a key for the new project only is enough)." },
  { name: "NEON_PROJECT_ID", value: "Optional, with NEON_API_KEY: the new Neon project → Settings → General." },
];

const FIRST_SETTINGS: { name: string; value: ReactNode }[] = [
  { name: "Gemini usage", value: <>The key count matches what you set on Vercel. Set the limits per model for the keys, then <b>Model test</b> once: a green answer means Gemini and Groq both work from Vercel.</> },
  { name: "AI settings → General", value: <>The job record time zone, and the sites Get JD skips.</> },
  { name: "AI settings → Prompts", value: <>Way A: the default prompts from step 14 are there (Get JD check, ChatGPT résumé and cover letter). Edit them to your wording. Way B: today&apos;s prompts are already there.</> },
  { name: "Categories", value: <>Name and colour for each group of candidates. <b>Global</b> is the default and stays.</> },
];

export function NewSetupTab() {
  return (
    <div className="space-y-5">
      <Card>
        <CardHeader
          description="Everything needed to run QTS from nothing: the accounts, the programs on the PC, the code cloned from GitHub, a new Neon database, a new Vercel site, its first settings, and a Chrome extension that signs in to it. Do the steps in order. Each one says where you do it."
          icon={<ClipboardList />}
          title="Set up QTS from scratch on a new Vercel and Neon"
        />
        <div className="mt-4 grid gap-1 lg:grid-cols-[repeat(4,minmax(0,1fr)_auto)_minmax(0,1fr)] lg:items-stretch">
          <Node lines={["Steps 1–3", "Accounts, programs, AI keys"]} title="1 · Before" tone="pc" />
          <Arrow />
          <Node lines={["Steps 4–7", "Clone, install, .env.local"]} title="2 · Code" tone="git" />
          <Arrow />
          <Node lines={["Steps 8–14", "New project, tables, data"]} title="3–4 · Neon" tone="db" />
          <Arrow />
          <Node lines={["Steps 15–22", "New project, variables, checks"]} title="5–6 · Vercel" tone="web" />
          <Arrow />
          <Node lines={["Steps 23–36", "Settings, people, extension, after"]} title="7–10 · Use" tone="ext" />
        </div>

        <div className="mt-6 grid gap-1 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)] lg:items-center">
          <Node lines={["passion-programmar/qts-startup", "or your own copy (step 5)"]} title="GitHub" tone="git" />
          <Arrow label="git clone" />
          <Node lines={["npm install, .env.local", "migrations and seeds (owner user)", "builds the extension zip"]} title="This PC" tone="pc" />
          <Arrow label="db:migrate" />
          <Node lines={["Tables, users, jobs, bids", "qts_runtime for the site"]} title="Neon" tone="db" />
          <Arrow label="DATABASE_URL" both />
          <Node lines={["Builds main by itself", "https://<name>.vercel.app", "The extension signs in here"]} title="Vercel" tone="web" />
        </div>

        <div className="mt-6 grid gap-6 lg:grid-cols-2">
          <div>
            <h3 className="text-sm font-semibold text-fg">What it costs</h3>
            <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[13px] leading-6 text-fg-soft">
              <li>Vercel Hobby, Neon Free, Gemini free keys and Groq free keys are enough to run QTS.</li>
              <li>Neon Free stops the database at its monthly compute limit: Database usage shows how close it is, and the standby copy (step 35) is the way out.</li>
              <li>Nothing else is installed on a server: no email service, no file storage. Résumé PDFs stay on each Manager&apos;s PC.</li>
            </ul>
          </div>
          <div>
            <h3 className="text-sm font-semibold text-fg">Choose one way before step 12</h3>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <Node lines={["A fresh QTS: only a Super Admin and the default prompts", "Admins, Managers, candidates and categories are made again on the site (Part 7)"]} title="A · Empty" tone="pc" />
              <Node lines={["Everything as it is today: users and passwords, candidates, jobs, bids, interviews, answers, prompts, settings", "Needs today's AUTH_SECRET and today's database address"]} title="B · Copy of today's data" tone="db" />
            </div>
          </div>
        </div>
      </Card>

      <Part description="Once, before anything else. On the web and on the PC that will build and manage QTS." icon={<Laptop />} number={1} title="Before you start: accounts, programs, keys">
        <ol className="space-y-6">
          <Step number={1} title="Make the accounts">
            <Table rows={ACCOUNTS} />
          </Step>
          <Step number={2} title="Install the programs on this PC">
            <ul className="list-disc space-y-1 pl-5">
              <li><b>Node.js</b> LTS from nodejs.org, version <b>20.9 or newer</b> (QTS runs on 24 today). npm comes with it.</li>
              <li><b>Git for Windows</b> from git-scm.com. The default choices are fine.</li>
              <li><b>Google Chrome</b>. The extension runs in it, and it prints the résumé PDFs.</li>
            </ul>
            <p>Open a new PowerShell window and check that each prints a version:</p>
            <CopyCommand label="PowerShell" text={CHECK_PROGRAMS} />
          </Step>
          <Step number={3} title="Make the AI keys">
            <p>Gemini: make a few keys on aistudio.google.com, ideally each in its own Google Cloud project. Groq: make a few keys on console.groq.com. Keep them in the password manager; they go only into Vercel (step 16), never into <Code>.env.local</Code>.</p>
            <Note tone="warn">Two QTS sites using the same keys share Google&apos;s and Groq&apos;s limits, but each counts only its own calls. If the old site stays in use, give the new one its own keys.</Note>
          </Step>
        </ol>
      </Part>

      <Part description="In PowerShell on this PC. The project folder is where every npm command below runs." icon={<FolderGit2 />} number={2} title="The code on this PC">
        <ol className="space-y-6">
          <Step number={4} title="Clone the code">
            <CopyCommand label="PowerShell" text={CLONE} />
            <p>Branch <b>main</b> is the code the live site runs. Git asks you to sign in to GitHub the first time if the repository is private to you.</p>
          </Step>
          <Step number={5} title="Your own GitHub copy (when Vercel cannot see the repository)">
            <p>Vercel builds only from a repository its GitHub sign-in can see. If the new Vercel account belongs to another GitHub user, or the new site should build only from your pushes:</p>
            <ol className="list-decimal space-y-1 pl-5">
              <li>github.com → <b>New repository</b> → Private, <b>empty</b> (no README, no .gitignore, no licence).</li>
              <li>Push the cloned code to it:</li>
            </ol>
            <CopyCommand label="PowerShell, in the project folder" text={OWN_REPOSITORY} />
            <p>From now on, &quot;the repository&quot; in this guide means this one: Vercel imports it (step 15), its Actions run the standby copy (step 35), and a release is <Code>git push mine main</Code>. New code from the original arrives with <Code>git pull origin main</Code>.</p>
          </Step>
          <Step number={6} title="Install the packages">
            <CopyCommand text="npm install" />
            <p>Takes a few minutes and makes the <Code>node_modules</Code> folder. Run it again after every pull that changes <Code>package.json</Code>.</p>
          </Step>
          <Step number={7} title="Make .env.local">
            <CopyCommand label="PowerShell" text="Copy-Item .env.example .env.local" />
            <p>Open <Code>.env.local</Code> in a text editor and fill it like this (DATABASE_URL comes in step 12):</p>
            <CopyCommand label=".env.local" text={LOCAL_ENV} />
            <CopyCommand label="A new AUTH_SECRET" text={NEW_AUTH_SECRET} />
            <Note><Code>.env.local</Code> is ignored by Git: it never goes to GitHub. Keep a copy in the password manager. The full list of variables is on the <a className="font-semibold underline" href="/settings/system-guide?tab=env">Environment variables</a> tab.</Note>
          </Step>
        </ol>
      </Part>

      <Part description="Done in the Neon console (console.neon.tech) and its SQL editor." icon={<Database />} number={3} title="Neon: the new database">
        <ol className="space-y-6">
          <Step number={8} title="Make the project">
            <p>Neon → <b>New project</b>. Name it, for example <b>qts-2</b>. Postgres version <b>18</b> (QTS runs on 18 today). Region <b>AWS US East 2 (Ohio)</b>, close to Vercel&apos;s servers.</p>
          </Step>
          <Step number={9} title="Copy the owner's two addresses">
            <p>The project → <b>Connect</b> → role <b>neondb_owner</b>, database <b>neondb</b>. Copy the address twice:</p>
            <ul className="list-disc space-y-1 pl-5">
              <li><b>Connection pooling on</b> (the host has <Code>-pooler</Code>): for this PC&apos;s <Code>.env.local</Code>, step 12.</li>
              <li><b>Connection pooling off</b> (direct): only for copying data, way B, and the standby copy.</li>
            </ul>
            <p>Save both in your password manager.</p>
          </Step>
          <Step number={10} title="Make the live site's own user">
            <p>The project → <b>SQL Editor</b> → paste this, put in a new password, <b>Run</b>. Use a long password of letters and digits only, so it fits in an address as it is.</p>
            <CopyCommand label="Neon SQL editor" text={RUNTIME_ROLE_SQL} />
            <p>This user can read and write rows but cannot change tables, so a leak of the site&apos;s address cannot drop the database.</p>
          </Step>
          <Step number={11} title="Write the live site's address">
            <p>Take the pooled owner address from step 9 and change only the user and the password:</p>
            <CopyCommand text={RUNTIME_ADDRESS} />
            <p>This is Vercel&apos;s DATABASE_URL in step 16. Save it in your password manager.</p>
          </Step>
        </ol>
      </Part>

      <Part description="Do A or B, not both. Both end with this PC pointing at the new database, which has every table." icon={<Split />} number={4} title="Data: empty or a copy">
        <div className="grid gap-8 lg:grid-cols-2">
          <div>
            <Way label="A · Empty" tone="a" />
            <ol className="space-y-6">
              <Step number={12} title="Point this PC at the new database">
                <p>In <Code>.env.local</Code>, set DATABASE_URL to the pooled <b>owner</b> address from step 9:</p>
                <CopyCommand text={LOCAL_DATABASE_LINES} />
              </Step>
              <Step number={13} title="Make the tables">
                <CopyCommand text="npm run db:migrate" />
                <p>Runs every file in <Code>drizzle/</Code> in order. Running it again is safe: applied ones are skipped.</p>
              </Step>
              <Step number={14} title="First Super Admin and the default prompts">
                <p>With SUPER_ADMIN_DISPLAY_NAME, SUPER_ADMIN_LOGIN_NAME and SUPER_ADMIN_PASSWORD set in step 7:</p>
                <CopyCommand text={"npm run db:seed:super-admin\nnpm run db:seed:prompts"} />
                <p>The first makes the one Super Admin (it refuses a second), the second the editable default prompts. Then delete SUPER_ADMIN_PASSWORD from <Code>.env.local</Code>.</p>
              </Step>
            </ol>
          </div>
          <div>
            <Way label="B · Copy of today's data" tone="b" />
            <ol className="space-y-6">
              <Step number={12} title="Two GitHub secrets">
                <p>github.com → the repository → Settings → Secrets and variables → <b>Actions</b>:</p>
                <ul className="list-disc space-y-1 pl-5">
                  <li><Code>BACKUP_SOURCE_DATABASE_URL</Code>: today&apos;s database, neondb_owner, pooling off.</li>
                  <li><Code>BACKUP_TARGET_DATABASE_URL</Code>: the new database, the direct address from step 9.</li>
                </ul>
                <Note tone="warn">GitHub never shows a secret again. If these two already hold the standby copy&apos;s addresses, make sure they are in your password manager: step 35 puts them back.</Note>
              </Step>
              <Step number={13} title="Copy">
                <p>Moving for good? Turn every Chrome&apos;s modes off first, so nothing is written after the copy.</p>
                <p>GitHub → <b>Actions</b> → <b>Database standby copy</b> → <b>Run workflow</b>. A green tick means the tables, users, jobs and bids match in both.</p>
              </Step>
              <Step number={14} title="Point this PC at the new database">
                <p>In <Code>.env.local</Code>, the same change as in A (step 12), and AUTH_SECRET = today&apos;s value. Then:</p>
                <CopyCommand text="npm run db:migrate" />
                <p>It should apply nothing new: the copy already has every table. No seeds: the users and prompts came with the copy.</p>
              </Step>
            </ol>
          </div>
        </div>
      </Part>

      <Part description="Done on vercel.com, signed in to the new Vercel account." icon={<Cloud />} number={5} title="Vercel: the new site">
        <ol className="space-y-6">
          <Step number={15} title="Import the code">
            <p>Vercel → <b>Add New</b> → <b>Project</b> → Import the repository (step 4 or step 5). The project name becomes the address: <b>qts-2</b> → <Code>qts-2.vercel.app</Code>. Vercel finds Next.js by itself: leave the framework, root folder and build settings as they are.</p>
            <p>The repository is not listed? <b>Adjust GitHub App Permissions</b> and give Vercel access to it, or use your own copy (step 5).</p>
          </Step>
          <Step number={16} title="Environment variables, before Deploy">
            <p>On the same screen open <b>Environment Variables</b> and add these for <b>Production</b>. Mark the secret ones <b>Sensitive</b>.</p>
            <Table rows={VERCEL_VARIABLES} />
            <CopyCommand label="A new AUTH_SECRET (way A)" text={NEW_AUTH_SECRET} />
            <p>Do not add SUPER_ADMIN_…, PDF_CHROME_EXECUTABLE_PATH or OPENAI_API_KEY: they are for this PC only, or unused. The optional ones are on the <b>Environment variables</b> tab.</p>
          </Step>
          <Step number={17} title="Deploy">
            <p>Click <b>Deploy</b>. It is usually <b>Ready</b> in 1–2 minutes. If the build is red, open its log: most often a variable is missing (Settings → Environment Variables, then Deployments → <b>Redeploy</b>).</p>
          </Step>
          <Step number={18} title="Only main builds">
            <p>Settings → <b>Environments</b> → Production: the branch is <b>main</b> (on older screens: Settings → Git → Production Branch). <Code>vercel.json</Code> already turns every other branch off, so there are no Preview builds.</p>
          </Step>
          <Step number={19} title="Write down the site's address">
            <p>Settings → <b>Domains</b>: <Code>https://&lt;name&gt;.vercel.app</Code>. Use this address in every step below. Never use the long address of a single deployment: Vercel protects those, so the extension cannot reach them.</p>
            <Note>Keep the .vercel.app address rather than your own domain: while applying, the extension never signs a Chrome out of .vercel.app sites.</Note>
          </Step>
        </ol>
      </Part>

      <Part description="On the new site, before any Chrome uses it." icon={<ShieldCheck />} number={6} title="Check the new site">
        <ol className="space-y-6">
          <Step number={20} title="It answers">
            <p>Open <Code>https://&lt;name&gt;.vercel.app/api/extension/auth/health</Code>: it shows <Code>{`{"success":true}`}</Code>.</p>
          </Step>
          <Step number={21} title="Sign in">
            <p>Open <Code>https://&lt;name&gt;.vercel.app/login</Code> and sign in as Super Admin: way A with the user name and password from step 7, way B with today&apos;s.</p>
          </Step>
          <Step number={22} title="All settings OK">
            <p>System guide → <b>Environment variables</b> shows <b>All settings OK</b>, and DATABASE_URL shows <b>role qts_runtime</b>. A red line says what to fix; after fixing it on Vercel: Deployments → <b>Redeploy</b>.</p>
          </Step>
        </ol>
      </Part>

      <Part description="On the new site. Way B already has all of this: check it and go on to Part 9." icon={<Settings2 />} number={7} title="First settings (Super Admin)">
        <ol className="space-y-6">
          <Step number={23} title="The Super Admin pages, in this order">
            <Table rows={FIRST_SETTINGS} />
          </Step>
          <Step number={24} title="The people">
            <div className="grid gap-1 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)] sm:items-center">
              <Node lines={["Seeded in step 14"]} title="Super Admin" tone="web" />
              <Arrow label="makes" />
              <Node lines={["People → add"]} title="Admin" tone="web" />
              <Arrow label="makes" />
              <Node lines={["Signed in as the Admin: People → add"]} title="Manager" tone="web" />
              <Arrow label="makes" />
              <Node lines={["Signed in as the Manager (Part 8)"]} title="Candidates" tone="ext" />
            </div>
            <p>Give each Admin and Manager a user name and a password (4 characters or more). They change their name, photo and password on <b>My profile</b>.</p>
          </Step>
          <Step number={25} title="Each Manager's switches">
            <p><b>AI settings → Managers</b>, one row per Manager:</p>
            <ul className="list-disc space-y-1 pl-5">
              <li><b>Apply</b>: Off, ChatGPT, or AI APIs (Gemini and Groq from step 16).</li>
              <li><b>ChatGPT URL</b>: <Code>https://chatgpt.com/</Code> or a ChatGPT Project link; Generation starts a fresh chat there for each job.</li>
              <li>Text highlights, job-page keywords, blocked URLs and the Companies page: as the Manager needs them.</li>
              <li>The <b>template grid</b> below the table: the résumé templates each Manager&apos;s Generation rotates through. At least one stays on.</li>
            </ul>
          </Step>
        </ol>
      </Part>

      <Part description="Signed in as each Manager, on the new site. QTS only works for candidates that are filled in here." icon={<UserPlus />} number={8} title="Candidates (Manager)">
        <ol className="space-y-6">
          <Step number={26} title="Add the candidates">
            <p><b>People</b> → add a candidate. Fill everything the job sites ask for:</p>
            <ul className="list-disc space-y-1 pl-5">
              <li>Name, email, phone, headline, LinkedIn and GitHub, address, city, country, nationality, category.</li>
              <li>Work history: <b>at least three</b> experiences, or Generation never picks the candidate&apos;s jobs. Education too.</li>
              <li><b>Matching Keywords</b>: what Get JD&apos;s AI matches the job against.</li>
              <li>Status <b>Active</b>: only active candidates get jobs. LinkedIn and Djinni status: <b>Applying</b> / <b>Live</b> where Easy Apply or djinni jobs are wanted.</li>
            </ul>
          </Step>
          <Step number={27} title="My profile → Verification mailbox (optional)">
            <p>The Manager&apos;s QTS Gmail that the candidates&apos; mailboxes forward sign-up codes to. Way B keeps it (same AUTH_SECRET); way A sets it again. Without it, the Manager types the codes.</p>
          </Step>
        </ol>
      </Part>

      <Part description="The extension's Hosting address is written into its zip, so the new site needs its own zip. Built on this PC, loaded in every Chrome that works." icon={<Puzzle />} number={9} title="Extension: sign in to the new site">
        <ol className="space-y-6">
          <Step number={28} title="Build a zip for the new site">
            <p>On this PC, in the project folder:</p>
            <CopyCommand text="npm run build:extension -- --server=https://<name>.vercel.app" />
            <p>It makes <Code>dist/qts-extension-&lt;version&gt;-&lt;name&gt;.vercel.app.zip</Code>. The last line it prints names the address inside the zip: check it.</p>
          </Step>
          <Step number={29} title="Unzip it to its own folder">
            <p>For example <Code>Documents\QTS-&lt;name&gt;</Code>. Chrome runs the extension from this folder, so keep it there. Other PCs get the same zip.</p>
          </Step>
          <Step number={30} title="Load it in Chrome">
            <p><Code>chrome://extensions</Code> → <b>Developer mode</b> on → <b>Load unpacked</b> → choose the folder.</p>
            <Note tone="warn">One QTS per Chrome. In a Chrome that already has QTS for another site, Remove that one first, or use another Chrome profile.</Note>
          </Step>
          <Step number={31} title="Sign in on the panel">
            <p><b>Alt+Q</b> opens the QTS panel → <b>Hosting</b> (in this zip, Hosting is the new site) → the Manager&apos;s user name and password. The sign-in lasts 7 days.</p>
          </Step>
          <Step number={32} title="ChatGPT, the résumé folder and the limits">
            <ul className="list-disc space-y-1 pl-5">
              <li>Sign in to chatgpt.com in this Chrome: Generation and Apply with ChatGPT use it.</li>
              <li>The first Generation or Apply asks for the résumé folder: choose <Code>Downloads\QTS_Resume</Code>.</li>
              <li>The panel&apos;s <b>Settings</b>: how many résumés Generation writes at once, and how many jobs Apply opens at once.</li>
            </ul>
          </Step>
          <Step number={33} title="A first job, end to end">
            <p>Open a job page → <b>Get JD</b> saves it for a candidate → <b>Generation</b> writes the résumé and cover letter into <Code>QTS_Resume</Code> → <b>Apply</b> fills the form → submit on the site → <b>Submitted</b> on the panel. The bid shows on the Bids page.</p>
          </Step>
        </ol>
      </Part>

      <Part description="So releases, backups and the two sites never get in each other's way." icon={<Flag />} number={10} title="After the setup">
        <ol className="space-y-6">
          <Step number={34} title="Every release">
            <p>New migrations in <Code>drizzle/</Code>? Run <Code>npm run db:migrate</Code> first (owner address in <Code>.env.local</Code>). Then push to the repository&apos;s <b>main</b>; Vercel builds it by itself. Details on the <a className="font-semibold text-primary-text underline" href="/settings/system-guide?tab=deploy">Deploy</a> tab.</p>
            <Note tone="warn">If both the old and the new Vercel projects build from the same repository, every push builds <b>both</b>: run <Code>npm run db:migrate</Code> once for each database (change the DATABASE_URL line between the two runs).</Note>
          </Step>
          <Step number={35} title="The standby copy">
            <p>A second Neon project that GitHub Actions fills every Sunday, for the day the main one hits Neon Free&apos;s limit. Set it up as on Deploy → <b>Standby database</b>: <Code>BACKUP_SOURCE_DATABASE_URL</Code> = the database the new site uses, <Code>BACKUP_TARGET_DATABASE_URL</Code> = its standby (way B: put back the values from step 12).</p>
          </Step>
          <Step number={36} title="Moving for good, and later zips">
            <ul className="list-disc space-y-1 pl-5">
              <li>Stop the old site: its Vercel project → Settings → Git → <b>Disconnect</b>, and remove the old QTS from every Chrome. Keep the old Neon project at least a week before you delete it.</li>
              <li>Every later extension zip: build it with <Code>--server=https://&lt;name&gt;.vercel.app</Code> again. Without it, the zip signs in to qts-job-system.vercel.app.</li>
              <li>Running the website on this PC for development: <Code>npm run dev</Code> → <Code>http://localhost:1027</Code>; the panel&apos;s <b>Local</b> signs in there. It uses the database in <Code>.env.local</Code>, and AI calls do not work locally.</li>
            </ul>
          </Step>
        </ol>
      </Part>
    </div>
  );
}
