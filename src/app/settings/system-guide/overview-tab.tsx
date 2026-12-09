import { Bot, Boxes, MousePointerClick, Network, Route, Settings2, Sparkles, Users } from "lucide-react";
import { Card, CardHeader } from "@/app/ui/card";
import { Area, Arrow, Code, Flow, Legend, Node, Note, type FlowStep } from "./guide-parts";

// "How it works": the parts of QTS and how they talk, who uses it, a job's path from a job page to
// an interview, how applying works, Custom jobs, what the Super Admin sets, and the work that runs
// by itself. Last brought up to date 2026-11-30.

const JOB_PATH: FlowStep[] = [
  { tone: "ext", title: "Find the job", text: "On a job page, Get JD reads the title, company and description. The Manager checks the draft (Gemini can check it too).", where: "Extension" },
  { tone: "web", title: "Save to Jobs", text: "Saved for one candidate account with status To do. It counts in the panel's Today: New and Job.", where: "Website + database" },
  { tone: "ai", title: "Write the résumé", text: "Generation sends the prompt to ChatGPT, a fresh chat per job, several jobs at once per Chrome. A failed one retries by itself.", where: "Extension + ChatGPT" },
  { tone: "pc", title: "Save the PDFs", text: "The résumé and cover letter are printed in Chrome with one of the templates left on for this Manager, and saved in Downloads\\QTS_Resume.", where: "This PC" },
  { tone: "ext", title: "Apply", text: "Apply or Auto Apply opens the job, fills the form by itself and asks the AI only what nothing else answers. See Applying below.", where: "Extension" },
  { tone: "web", title: "Submitted", text: "The Manager submits on the site, then clicks Submitted on the panel: a bid is saved for good. The daily clean-up clears the job row later.", where: "Website + database" },
  { tone: "web", title: "Interviews", text: "Rounds go Intro → Tech → Final → Offer on one job track, in CET, each with a caller.", where: "Website" },
  { tone: "web", title: "Overview", text: "Charts count bids per day against the target and show how the interview rounds went.", where: "Website" },
];

const APPLY_PATH: FlowStep[] = [
  { tone: "ext", title: "Take a job", text: "A job that finished Generation is claimed for this Chrome. Several at once, up to the Manager's limit, each in its own tab.", where: "Extension + website" },
  { tone: "ext", title: "Reach the form", text: "Apply is clicked before Sign in or Register. If an account is needed: Sign in with email and the stored password, never Google or LinkedIn.", where: "Extension" },
  { tone: "mail", title: "Email codes", text: "A code or link the site emails is forwarded to the Manager's QTS Gmail. The server reads it there, the extension types the code or opens the link.", where: "Gmail + website" },
  { tone: "ext", title: "Fill the form", text: "Old values emptied, the résumé and cover letter attached, then every box filled from the profile and saved answers, in one pass.", where: "Extension" },
  { tone: "ai", title: "AI answers the rest", text: "Only the questions nothing else answers, required and optional. It is asked by itself after each step; Alt+A asks again.", where: "ChatGPT or Gemini · Groq" },
  { tone: "ext", title: "The Manager checks", text: "QTS never clicks Submit. The Manager checks the answers and clicks Next and Submit on the site.", where: "Extension panel" },
  { tone: "web", title: "Submitted or Give back", text: "Submitted on the panel saves the bid. Give back returns the job unchanged, to be taken again later.", where: "Extension + website" },
];

const APPLY_CHOICES: { title: string; tone: "pc" | "ai" | "web"; lines: string[] }[] = [
  { title: "Off", tone: "pc", lines: ["The Manager cannot apply", "Apply and Auto Apply are both off"] },
  { title: "ChatGPT", tone: "ai", lines: ["Apply and Auto Apply are on", "Both ask ChatGPT in a Chrome tab, where the Manager is signed in"] },
  { title: "AI APIs", tone: "web", lines: ["Apply and Auto Apply are on", "Apply still asks ChatGPT", "Auto Apply asks Gemini and Groq through the QTS server"] },
];

const ROLES: { title: string; tone: "git" | "web" | "ext" | "pc"; who: string; sees: string }[] = [
  { title: "Super Admin", tone: "git", who: "Runs the whole system (this account).", sees: "Overview, People, Companies, Categories, AI settings, Gemini usage, Database usage, System guide" },
  { title: "Admin", tone: "web", who: "Has Managers under them and keeps the Callers list.", sees: "Overview, People, Callers" },
  { title: "Manager", tone: "ext", who: "Owns candidate accounts and runs the Chrome extension.", sees: "Overview, Jobs, Companies (when switched on), Bids, Interviews, Resume, People, Answers, AI prompts, Useful prompts, Auto Apply settings" },
  { title: "Account", tone: "pc", who: "A candidate profile: experience, education, LinkedIn status. It never signs in.", sees: "Every job, bid and interview belongs to one account and never moves to another." },
];

const SUPER_ADMIN_SETS: { where: string; what: string }[] = [
  { where: "AI settings → Managers", what: "Per Manager: Apply (Off · ChatGPT · AI APIs), ChatGPT URL, text highlights, job-page keywords, blocked URLs, LinkedIn skip-list and the Companies page. Below the table, the template grid: which résumé templates each Manager's Generation rotates through (at least one stays on)." },
  { where: "AI settings → Prompts", what: "The global prompt library and the Managers' own prompts, with their versions." },
  { where: "AI settings → General", what: "The job record time zone and the sites Get JD skips." },
  { where: "Categories", what: "Each category's name and colour. A new colour resets its candidates' label colours." },
  { where: "Gemini usage", what: "Limits per key and model, the exact tokens sent and received on every call, and the estimate factor per model." },
  { where: "Database usage", what: "Overview (the three Neon limits and the month's forecast), Free up space (one-click clean-ups, never bids) and Advanced." },
];

export function OverviewTab() {
  return (
    <div className="space-y-5">
      <Card>
        <CardHeader description="The extension works on job pages and in ChatGPT. The website keeps the lists and the rules. The database remembers everything." icon={<Network />} title="The parts and how they talk" />
        <div className="mt-4 grid gap-2 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] lg:items-center">
          <Area title="Manager's PC · several Chromes, one PC">
            <Node lines={["Get JD reads job pages", "Generation writes résumés, several at once", "Apply / Auto Apply fill forms by themselves", "Custom: pasted jobs", "Today: New · Job · Applied"]} title="Chrome extension (QTS panel)" tone="ext" />
            <Arrow both label="prompt and answer" vertical />
            <Node lines={["Writes each résumé and cover letter, a fresh chat per job", "Answers Apply's open questions", "The Manager is signed in there"]} title="ChatGPT website" tone="ai" />
            <Arrow label="PDFs" vertical />
            <Node lines={["One folder per job: résumé + cover letter", "Apply attaches the files from here"]} title="Downloads\QTS_Resume" tone="pc" />
          </Area>
          <Arrow both label={<>HTTPS<br />signed-in API</>} />
          <Area title="Cloud">
            <Node lines={["The code. Branch main is the live site", "GitHub Actions: the weekly standby database copy"]} title="GitHub · passion-programmar/qts-startup" tone="git" />
            <Arrow label="every push to main builds" vertical />
            <Node lines={["Pages for each role", "API the extension calls", "qts-job-system.vercel.app"]} title="QTS website · Vercel" tone="web" />
            <div className="grid gap-2 sm:grid-cols-3">
              <div className="min-w-0">
                <Arrow both label="rows" vertical />
                <Node lines={["Users, jobs, bids, interviews, answers, settings", "Copied every Sunday to qts-standby"]} title="Neon Postgres" tone="db" />
              </div>
              <div className="min-w-0">
                <Arrow both label="API keys" vertical />
                <Node lines={["Get JD checks: Gemini first, Groq last", "Ask AI: Groq first, then Gemini"]} title="Gemini · Groq" tone="ai" />
              </div>
              <div className="min-w-0">
                <Arrow label="IMAP" vertical />
                <Node lines={["One per Manager, set on My profile", "Candidates' mailboxes forward codes here"]} title="QTS Gmail" tone="mail" />
              </div>
            </div>
          </Area>
        </div>
        <div className="mt-4"><Legend /></div>
      </Card>

      <Card>
        <CardHeader description="Each role adds the next one. Callers belong to an Admin and are picked on interviews." icon={<Users />} title="Who uses QTS" />
        <div className="mt-4 grid gap-1 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)] lg:items-stretch">
          {ROLES.map((role, index) => (
            <div className="contents" key={role.title}>
              {index > 0 ? <Arrow label="adds" /> : null}
              <Node title={role.title} tone={role.tone}>
                <p className="mt-1 text-[12.5px] leading-5 text-fg-soft">{role.who}</p>
                <p className="mt-2 text-[11px] font-semibold uppercase tracking-wide text-fg-muted">{index === 3 ? "Rule" : "Sees"}</p>
                <p className="text-[12.5px] leading-5 text-fg-soft">{role.sees}</p>
              </Node>
            </div>
          ))}
        </div>
      </Card>

      <Card>
        <CardHeader description="One job row is one job for one candidate: the same job for three candidates is three rows." icon={<Route />} title="A job's path, start to finish" />
        <div className="mt-4"><Flow steps={JOB_PATH} /></div>
      </Card>

      <Card>
        <CardHeader description="Apply and Auto Apply are one engine. They differ mainly in which AI answers the open questions." icon={<MousePointerClick />} title="Applying" />
        <div className="mt-4"><Flow steps={APPLY_PATH} /></div>
        <p className="mt-5 text-sm font-semibold text-fg">The Super Admin&apos;s choice per Manager</p>
        <p className="mb-2 text-xs text-fg-muted">AI settings → Managers → Apply</p>
        <div className="grid gap-1 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)] lg:items-stretch">
          {APPLY_CHOICES.map((choice, index) => (
            <div className="contents" key={choice.title}>
              {index > 0 ? <Arrow label="or" /> : null}
              <Node lines={choice.lines} title={choice.title} tone={choice.tone} />
            </div>
          ))}
        </div>
        <div className="mt-4 grid gap-2 md:grid-cols-2">
          <Note>Links: only LinkedIn and GitHub are filled. Other link boxes are never filled or sent to an AI.</Note>
          <Note>ChatGPT gets the prompt, job description, résumé and questions, never the cover letter or contact details. Jobs whose link is on linkedin.com or djinni.co are never applied to: the Manager applies to them by hand.</Note>
        </div>
      </Card>

      <Card>
        <CardHeader description="For an Easy Apply job or a recruiter's message, when there is no job page to read." icon={<Sparkles />} title="Custom jobs" />
        <div className="mt-4 grid gap-1 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)] lg:items-stretch">
          <Node lines={["Account, job description, title, company, link or note", "Easy Apply: Read this page fills them from the open job page", "Easy Apply lists only accounts whose LinkedIn status is Applying"]} title="Paste in the panel" tone="ext" />
          <Arrow />
          <Node lines={["Goes to the front of the Generation queue", "Any Chrome running Generation writes it next"]} title="Résumé first" tone="ai" />
          <Arrow />
          <Node lines={["Its card shows in every Chrome, with the Chrome it was made in"]} title="Card everywhere" tone="ext" />
          <Arrow />
          <Node lines={["The Manager applies on the site, then clicks Submitted in any Chrome", "The bid is saved once"]} title="Submitted" tone="web" />
        </div>
      </Card>

      <Card>
        <CardHeader description="Where each switch is. Everything here is changed on the website and reaches every Chrome by itself." icon={<Settings2 />} title="What the Super Admin sets" />
        <dl className="mt-4 grid grid-cols-1 gap-x-6 gap-y-3 text-[13px] leading-6 md:grid-cols-[auto_minmax(0,1fr)]">
          {SUPER_ADMIN_SETS.map((row) => (
            <div className="contents" key={row.where}>
              <dt className="font-semibold text-fg">{row.where}</dt>
              <dd className="text-fg-soft">{row.what}</dd>
            </div>
          ))}
        </dl>
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader description="Vercel runs no scheduled jobs: these run inside requests that happen anyway. Only the standby copy runs on a timer, on GitHub." icon={<Bot />} title="Work that runs by itself" />
          <ul className="mt-4 space-y-2.5 text-[13px] leading-6 text-fg-soft">
            <li><b className="text-fg">Applied job rows, once a day</b>: the first Get JD start after 4:00 PM Romania time asks the Manager to clear them. Bids are never cleared.</li>
            <li><b className="text-fg">Database clean-up, once a day</b>: old Generation runs, expired Get JD checks, AI call logs after about 3 days, and questions and LinkedIn skip-list rows unseen for 90 days. Neon&apos;s usage is checked right after. Database usage → Free up space.</li>
            <li><b className="text-fg">Failed résumés retry by themselves</b>: after 10 minutes, 30 minutes, 1 hour and 2 hours.</li>
            <li><b className="text-fg">AI keys take turns</b>: in random order, no key twice until every key usable today was used. Get JD: Gemini 3.6 Flash → 3.5 Flash-Lite → Groq. Ask AI: Groq → Flash-Lite → 3.6 Flash.</li>
            <li><b className="text-fg">Chromes rest when nobody works</b>: away from the PC (no input for 10 minutes, or the screen locked) a Chrome makes no calls. Modes turn off after 20 minutes with nothing to do, or 2 hours away. The heartbeat says when new work is ready.</li>
            <li><b className="text-fg">Email codes</b>: checked 0:30, 1:00, 2:00 and 3:00 minutes after a site asks for one, every waiting application in one request.</li>
            <li><b className="text-fg">Database limits</b>: a banner warns the Super Admin from the first level, and every Manager from 85%.</li>
            <li><b className="text-fg">Standby copy</b>: every Sunday at 02:30 UTC (04:30 Romania), GitHub Actions copies the database into the Neon project qts-standby. See Deploy.</li>
          </ul>
        </Card>
        <Card>
          <CardHeader description="What the code is made of, for anyone who works on it." icon={<Boxes />} title="Built with" />
          <dl className="mt-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-[13px] leading-6">
            <dt className="font-semibold text-fg">Website</dt><dd className="text-fg-soft">Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4</dd>
            <dt className="font-semibold text-fg">Database</dt><dd className="text-fg-soft">Neon Postgres 18 through Drizzle ORM; migrations in <Code>drizzle/</Code></dd>
            <dt className="font-semibold text-fg">Extension</dt><dd className="text-fg-soft">Chrome, Manifest V3, plain JavaScript in <Code>extension/</Code></dd>
            <dt className="font-semibold text-fg">PDFs</dt><dd className="text-fg-soft">15 résumé templates (QTS Template 1–15), printed in the extension&apos;s Chrome; the website can print them too with its own Chromium</dd>
            <dt className="font-semibold text-fg">Email</dt><dd className="text-fg-soft">Each Manager&apos;s QTS Gmail, read over IMAP with an app password (saved encrypted)</dd>
            <dt className="font-semibold text-fg">Hosting</dt><dd className="text-fg-soft">Vercel (free Hobby plan) and Neon (free plan); usage on Database usage</dd>
            <dt className="font-semibold text-fg">Code</dt><dd className="text-fg-soft">GitHub, branch <Code>main</Code> = live; work branch <Code>qts-startup-deploy</Code>; GitHub Actions for the standby copy</dd>
          </dl>
        </Card>
      </div>

      <Note>All times on the Interviews page are CET. Job dates use the job record time zone chosen in AI settings → General.</Note>
    </div>
  );
}
