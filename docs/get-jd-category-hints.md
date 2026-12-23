# Get JD category hints

Status: built (2026-12-22). The lists in `scripts/data/category-technologies.json` are loaded into the database by
`npm run db:load:category-skills -- --apply` (each category's list in `categories.skills`, the shared lists and the
version in the `category_skills` settings row). The extension keeps a copy (`extension/shared/category-hint.js`
runs the hint locally; it re-downloads only when the version changes) and, in the manual review, shows the hint line,
lists the best fits first with ① ② ③ and ticks the top 3 plus anyone else within 10% of #1. The Manager reviews and
can change every tick before Save.

Final test (2026-12-22, 105 new live jobs, 3 independent AI judges): category 88%, best person in the top 3 81%,
#1 a good pick 93%, exact #1 61%. Ticking the top 3 + within 10% ticks the judges' best person on 85% of jobs.
Earlier sections below describe the design and earlier test rounds.

## Goal

In Get JD manual mode the Manager picks candidates for a job by hand. The hint shows which category the job belongs to
and ranks the candidates of that category, so the Manager does not have to read each job description. It is only a
hint: QTS never picks, hides or blocks a candidate.

## Flow

```text
Get JD reads the job page: job title + full JD text
  A. Job title words name a category?            yes → that category
  B. Otherwise: JD technologies, weighted per category
  C. Few technologies: category work phrases
  D. Decide: top score (≥ 3) = category; a second one at ≥ 60% of the top (mixed jobs);
     Full Stack when frontend (≥ 6) and Backend (≥ 3) technologies both appear;
     confidence High ≥ 12 · Medium ≥ 6 · Low ≥ 3 · below 3 Unclear (no ranking)
  E. Candidates of that category (profile category) + Global candidates (fit any job)
  F. Score each candidate: skills match (later, from the Skills line of Matching Keywords; a skill that is
     not listed never lowers the score) · sub-area match from previous job titles · recent titles count
     more · time in that kind of role · level words ignored · headline and "Not:" not used
  G. Panel: category + confidence, candidates ranked best first; the Manager ticks as today
```

Categories with lists: DevOps / Cloud, AI / ML (including data engineering), Backend, Full Stack (including
frontend). Global fits any job and has no list.

## Weights

| Kind | Weight | Examples |
|---|---|---|
| Only one category | ×3 | Terraform, PyTorch, Spring Boot, React |
| Shared by two | ×1 | Node.js, TypeScript, PostgreSQL (Backend + Full Stack); Go (Backend + DevOps) |
| Everyday (every engineer's JD) | ×0.3 | AWS, S3, IAM, Kubernetes, Docker, Datadog, GitHub Actions |
| AI assistant names | ×0.3 | Claude, ChatGPT, Copilot, Cursor |
| Ignored | 0 | GDPR, SOC 2, Salesforce, SAP, Excel, Figma |

Ambiguous names (Go, Spring, Chef, Flux, Ray…) have matching rules in the data file.

## Tests (read-only, 748 real job descriptions: bid jobs + a list of new job links)

| | First lists (341 technologies) | Researched lists (~1,200) |
|---|---|---|
| Category found from the JD | 95% | 95% |
| JD category fits the job title | 85–86% | 87% |
| High-confidence detections | 56% | 68% |
| Jobs given two categories | 30% | 26% |
| Title first, else JD: category given | 98% | 98% |

Earlier tests on the bid history (candidates actually applied with as the answer key): job title, else JD
technologies, matched against the candidate's profile category (Global = any job) hinted about 90% of the
candidates the Manager used, about one extra candidate per job. DevOps and AI / ML jobs are near-perfect;
Backend and Data jobs are weaker, mostly because the Manager applies candidates across roles there.

Known limits: truly vague titles with few technologies stay Unclear (2–3%); mixed jobs (e.g. full-stack work on AI
agents) get two categories; a company or product name in a JD (e.g. a speech-AI vendor) can tip a job. Open doubts
from the research: AI wording (AI agents, MCP, generative AI) still pulls a few DevOps and Backend JDs to AI / ML (a
middle weight for such entries would fix some); "Infrastructure as Code" appears in 28% of JDs and makes a few
Backend JDs read as DevOps; bare "Oracle", "Shopify", "WordPress", "Vault" and "R" are not matched on their own (in
these JDs they were mostly company names or other words). In the data file, ambiguous=true means "match
case-sensitively"; the context rules in ambiguousRules still have to be built into the matcher.

## Estimated skills (2026-12-23)

The Manager's idea: each candidate gets estimated skills from the skill list, the technologies of the sub-areas
their titles show (newer titles count more). The job's technologies (requirements weighted more) are compared
with them one by one, and that match (0–1, ×6) adds to the title score; the tick rule is unchanged. Measured on
378 judged jobs (124 web, 255 saved bids): ticked people who fit 90/79/77% → 92/82/81%, suitable people ticked
81/71/68% → 82/73/71%, best person ticked 96/85/80% → 95/87/81%. Tried and dropped (no gain): title families,
seniority/years, wider pools, ignoring the newest or oldest title, a fixed score or match line, ticking #3 only
when close to #1. Real per-candidate skills (a Skills field) would be the next step if more is wanted.
## Real-world job titles (2026-12-23)

The skill lists were grown from real job titles (900 from saved bids and jobs, 2,804 from 40 companies' job
boards), inside the 4 categories: 9 new sub-areas (DevOps: Database Administration & Reliability; IT Systems,
Identity & Tools Administration · AI / ML: Search, Ranking & Recommendation; Robotics, Autonomy & Reinforcement
Learning · Backend: C / C++ & systems programming; Enterprise platforms (Salesforce, SAP, ServiceNow, NetSuite);
Blockchain & Web3 · Full Stack: Native mobile (iOS, Android, Flutter); QA & test automation), their technologies,
more title words, and title rules for existing sub-areas (network, storage, data center, DBA, inference, research,
payments, streaming, frontend, …). General titles (Software Engineer, Forward Deployed Engineer, Founding Engineer,
Member of Technical Staff, …) count for Backend and Full Stack; the job text decides. Titles QTS reads to a
sub-area: saved bids and jobs 78% → 84%, job-board engineering titles 56% → 70%. On the 378 judged jobs nothing
got worse (best candidate ticked 95/87/81% → 94/89/83%). Salesforce, MuleSoft, ServiceNow, SAP and NetSuite moved
from the ignore list to Backend. The full title list: the planning file in the session notes.
## Bulk add jobs from links

Built 2026-12-22: Super Admin turns Bulk add on per Manager (Settings › Managers, `users.can_use_bulk_add`); the
QTS panel's "Bulk add" reads up to 50 links (`extension/shared/bulk-job-reader.js`, run by
`extension/background/bulk-add.js`, shown on its own full extension page `extension/bulk/bulk-add.html`, opened in a tab from the launcher since 2026-12-22: the list on the left, the chosen job with every candidate and its whole text on the right). Closed jobs leave the list
(only their count shows). Pages that need a browser are read automatically in a hidden background tab (one at a
time, opened next to the Manager's tab and closed after reading, via `readJobInHiddenTab` in the service worker);
LinkedIn links are never opened and stay for the Manager; apply-form links are read from their job page first
(`descriptionUrlOf`); Greenhouse `?gh_jid=` links on company sites are resolved to their real board. Only pages that
still show no job after the hidden tab offer "Open in tab" for the normal Get JD. On the 225 saved bid links that
needed a tab (headless test, 2026-12-22): 95 now ready, 6 closed, 51 LinkedIn left, 73 still need a tab (mostly
Workday). Checked on
126 live jobs: title and company 100%, full JD 99% (against each page's own JobPosting data). The plan:

Judge test (2026-12-23): accuracy is measured against the live job page, never against what QTS saved
(saved rows can be wrong). 103 saved bid links (used only as a list of real jobs) were read by Bulk add, and 3
independent AI judges compared each title, company and job text with what a browser showed. After the fixes:
title 100 of 100 judged right, company 100 right (1 split: a recruiter posting that names its client), job text
89 full, 0 partial or wrong (the rest could not be checked: the live page was blocked or blank for the judges).
Fixed from the judges' findings: security walls ("you have been blocked") are never a job; closed notices in
several languages ("Offer expired", "inte längre aktiv") remove the job; application forms are never the job
text; jobs in an embedded job board (iframe) are read from that board; Oracle sites name their company; job
sites and careers software (Justjoin, Factorial, Otta) are never the company; legal text is cut from names.
Second judge set (2026-12-23, 102 other saved bid links): after fixes, title 99 of 99 judged right, company 97 of
98 (the last one, a careers banner "Work at Chess.com!", is fixed since), job text 74 full, none partial or
wrong. Fixed from it: a closed Greenhouse job on a company page (its board shows the whole list) is closed; from
an iframe only one job's own board data counts; "Page not found" and "no longer open for applications" pages are
closed; page code (JSON) is never job text; Factorial on every domain; on a company's Workday address the
company is the one in the address as the text spells it ("Palo Alto Networks", not a local legal entity), and
Workday entity codes ("PL01 …") are cut.
Fresh jobs (2026-12-23): 101 live tech jobs from 40 companies' own job boards and careers pages (Greenhouse,
Ashby, Lever, SmartRecruiters, Workday, Oracle, Recruitee; Stripe, OpenAI, Airbnb, Datadog, Salesforce, Akamai, …),
judged the same way: title 100 of 100 judged right, company 101 of 101, job text 88 full and 1 partial (Stripe: its
page adds "In-office expectations" and "Pay and benefits" after the Greenhouse job; such sections are now kept).
The Manager pastes many job links; QTS reads each full job description without opening a tab, gives each job its
category hint and suggested candidates, and saves the jobs the Manager confirms. Tried read-only on 1,287 links
(2026-12-21): about 60% readable this way; the rest need a real tab (JavaScript-only pages, Workday, LinkedIn,
Djinni) or were closed.

```text
Manager pastes job links (Get JD panel)
  ▼
Clean the list: drop duplicates (same job, other tracking links) and jobs already saved
  ▼
Read each link from the extension (own connection), one request per second per site:
  1. public job-board data (Ashby, Greenhouse, Lever, Workable, SmartRecruiters, Recruitee) → title + full JD
  2. else the page's JobPosting data → title + full JD
  3. else the page text, when it reads like a job description
  4. else "needs a tab" (JavaScript-only, Workday, LinkedIn, Djinni) → open it and use Get JD as today
  closed job → marked closed, skipped
  ▼
Category hint per job: category + sub-area + candidates ranked by their previous titles
  ▼
Review list: the Manager ticks candidates per job → Save (the same save as Get JD)
  ▼
Saved jobs go to Generation as usual
```
