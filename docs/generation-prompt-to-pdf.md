# Generation prompt-to-PDF flow

This describes the current implementation. ChatGPT supplies JSON through its browser UI; Generation does not call the OpenAI API directly or ask ChatGPT to create PDF files.

## End-to-end flow

```text
Extension claims saved job and maintains lease
  -> POST /api/extension/generation/start
     -> load candidate/job data, select prompt and rotate template
     -> compose prompt and save pending generation run
  -> send prompt in a pinned tab opened at the Manager's ChatGPT URL, with QTS_GENERATION_ID marker
  -> read task-associated assistant response and extract JSON
  -> POST /api/extension/generation/complete
     -> require V2, parse, validate identity/target, clean and revalidate
     -> save completed run
  -> GET /api/extension/generation/artifacts?...&print=chrome
     -> return template print job and three file descriptors
  -> print both PDFs locally; validate actual PDF page counts
     -> technical local failure: request server printing
  -> download resume PDF, cover-letter PDF and JD.txt; await each download
  -> POST /api/extension/generation/finalize
     -> job completed, paths/text saved, generation run delivered
```

## Generation method "ChatGPT plugin" (2026-12-21)

The Super Admin sets each Manager's Generation method on the Settings page (`users.generation_method`): **Page** (`chatgpt_page`, the default) is the flow above; **Plugin** (`chatgpt_plugin`) has ChatGPT save its answer to QTS through the QTS Resume Generator plugin, an MCP server at `/api/mcp` (Streamable HTTP, JSON answers, no sessions). The Manager adds it once in ChatGPT: Plugins → Add custom MCP server, the QTS address followed by `/api/mcp`, Authentication **No authentication**.

```text
start (plugin Manager) -> run saved with the SHA-256 of a new save token (32 random bytes, 30 minutes)
  -> answer: delivery "plugin", prompt = a short message (the plugin tag, generationId, saveToken);
     fallbackPrompt = the full prompt + save instructions; the saved prompt has no token
  -> the chat shows only the short message; ChatGPT calls get_generation_task(generationId, saveToken)
     -> the full prompt + save instructions (read-only, same checks as the save below)
  -> ChatGPT calls save_generation(generationId, saveToken, document)
     -> allowed only for that pending run with that unexpired token, while a Chrome holds the job,
        for an active Manager still on "Plugin"; otherwise one answer that names no run
     -> the same checks and save as /complete (src/server/generation/save-generation-result.ts)
        refused with the reason (ChatGPT fixes and calls again, token kept) or saved (token spent)
  -> the extension asks the heartbeat (with generationId) whether the run was saved: runSaved
  -> saved: PDFs, downloads and finalize as above; not saved within 2 minutes of the answer: the page is read as above
```

The chat shows the full prompt only inside get_generation_task's details. When ChatGPT cannot use the plugin it replies "QTS plugin unavailable" (or nothing is saved), and the extension sends fallbackPrompt in the same chat; its answer is saved through the plugin or read off the page as above. A new ChatGPT chat has no plugin turned on; the messages carry the tag `$qts-resume-generator`, which turns it on for that message (the same as picking it from the + menu; tried 2026-12-21). The tag comes from the plugin's name, so the Manager names it exactly "QTS Resume Generator". The plugin returns only the prompt a run's own token unlocks (the text QTS would otherwise paste into that chat), so it needs no sign-in. get_generation_task is marked read-only; save_generation is marked as a write (`readOnlyHint: false`), so ChatGPT may ask the Manager to allow it; the extension's card says so while it waits.

## Eligibility, retries and prompt selection

The extension claims the oldest eligible saved job; the persisted `queued` status is not required. A Jobs-row action may save a prompt selection for that job, but does not gate whether the job can be claimed. Eligibility requires a saved description, at least three candidate experience records, no existing resume path, and an active, unblocked candidate account owned by the Manager. (The JD matching note was removed on 2026-11-15; Active status is the only account gate.) The start route rechecks ownership, the active lease, saved description, and resume path, plus candidate name/email. The extension also checks the saved job URL, title and description. The company may be empty: Get JD leaves an unknown company empty, and the documents then name no company and the cover letter goes to the Hiring Manager. Get JD in Gemini mode matches only candidates that Generation can use (a name, an email and at least three experience records), so no job is saved that could never be generated.

The five-minute lease is the server's processing indicator. When it expires, the job is ready to be claimed by another Chrome and status checks report `ready`, not `processing`. Cancelling deletes the unfinished run, clears the hold, and removes any partial downloads; it does not increment or save a failure count. If Generation remains on, the same eligible job can be claimed again immediately. Other generation failures are retried automatically without Manager action, and never hold up the queue: the failed job waits 10 minutes, then 30 minutes, 1 hour and every 2 hours after that, while the claim skips it (`excludedJobIds`) and takes the next ready job. The schedule is kept only in that Chrome's storage (`qtsGenerationRetries`, forgotten after delivery or 7 days); the server still records no failure count. Shared setup failures and uncertain delivery stop the queue rather than retrying automatically.

When `jobs.generationPromptId` is set, selection uses that specific active, unarchived Manager-owned OpenAI document-generation prompt. An unavailable explicit selection fails with `generation_prompt_missing`; it does not silently select another prompt. Otherwise, Manager prompt groups rotate by least-recent use (unused first), with the active Super Admin default used when no Manager prompt exists. Missing configuration stops Generation. The 13 PDF templates rotate separately by least-recent use. Selection history comes from saved generation runs.

The candidate reference contains name, email, phone, headline, LinkedIn URL, joined address/location, education and experience. Current/recent education and experience come first. Job data contains normalized URL, title, company, location, employment/workplace type, salary and effective saved description.

`composeGenerationPrompt()` removes legacy `{{candidate_profile}}`, `{{job_description}}` and `{{document_type}}` placeholders and standalone legacy label blocks. It preserves remaining Manager writing preferences, appends `DOCUMENT_FORMAT_RULES` and its output shape, then appends one `Candidate profile:` JSON block and one `Job data:` JSON block. It does not substitute duplicate reference data into placeholders.

The run saves the selected prompt text/version, composed prompt, PDF template and job snapshot before ChatGPT responds. The extension prepends:

```text
QTS_GENERATION_ID: <generation UUID>
The identifier above is transport metadata. Do not include it in the output JSON.
```

## Manager-controlled content and technical validation

New completions require **V2 resume JSON**, with exactly `targetCompany`, `applyJobTitle`, `name`, `title`, `contact`, `summary`, `skills`, `experience` and `education`. Projects are not added. Skills are `{ category, items }` with comma-separated skill names. Experience entries are `{ company, location, role, dates, bullets }`; education entries are `{ institution, location, degree, field, dates }`.

The existing cover-letter structure is unchanged: candidate, targetRole, targetCompany, recipient, subject, salutation, bodyParagraphs, closing and signatureName. Both the prompt and parser require **1–6 nonempty paragraphs, each at most 900 characters**. `DOCUMENT_OUTPUT_SHAPE` in `generation-format.ts` is the authoritative full shape.

The Manager prompt controls ATS optimization, JD keyword selection, summary and headline tailoring, technical skills, experience bullet wording and quantity, technology emphasis, leadership responsibilities and cover-letter writing style. The fixed instructions appended by the application describe JSON structure, identity and formatting. They do not require the saved professional headline or restrict content to exact saved-history wording. Candidate profile and job data are still inserted automatically.

The extension tolerates a JSON object, JSON code fence or package surrounded by text when extracting the response. A long answer split over more than one ChatGPT message is read as one answer, and the package is found by matching braces: also when commentary after the JSON contains braces, when the résumé and cover letter arrive in two code blocks, when ChatGPT repeats a partial object, or when a JSON string holds a raw line break. When the reply echoes an empty output shape or a brief résumé before the documents, the fullest résumé and cover letter win, not the longest text. Typographic quotes around keys and non-breaking spaces between tokens are repaired, and the prompt's own code block (its output shape) is never read as the answer. A reply that is still arriving (a continued message, a late chunk) is read again before it is called unusable, and a complete shorter answer replaces a longer broken one. When ChatGPT's message markup hides the answer from QTS, the task's own code blocks are read instead. Completion requires V2 and retains core-section, field/type, email-format and cover-letter validation. Essential identity and target checks remain:

- Candidate name/email and contact data match the saved profile, including absent optional contact fields; the cover-letter signature must match the candidate name. The professional headline is content, not an identity field.
- Target company and role must match the saved job.
- The parser continues checking consistency between resume and cover-letter candidate identity and target role/company.

There is no backend source-fact matching for skills, technologies, employment or education, and no synonym matching or technology whitelist. Additional or rewritten history entries and technical/ATS wording are not rejected solely because they do not appear in saved candidate text. The completion route no longer loads education or experience descriptions for content validation. Content accuracy is governed by the selected Manager prompt and review, not semantic backend checks.

Cleanup removes placeholders, unsupported formatting, decorative/hidden characters and HTML while preserving allowed bold. It does not source-match summary emphasis, impose a bold-keyword quota, or remove bullets for being short. The cleaned package is parsed and identity/target-checked again. If cleaning invalidates it, the original already-valid package is retained with a logged warning. Existing technical limits, including section/array/string limits and 900-character cover-letter paragraphs, still apply.

Every job is sent in a fresh ChatGPT chat (a new pinned tab at the Manager's ChatGPT address, so its project or GPT stays), so no earlier candidate's résumé is in the conversation. An extraction/validation failure gets one corrective follow-up in the same conversation that says what the answer held — its V2 `skills`, `experience` and `education` lists, or the V1 sections of an older answer — so ChatGPT corrects exactly that. A ChatGPT page error can trigger one fresh-tab retry with the full original task. Unusable temporary runs are removed and are not delivered.

## Rendering and page limits

`loadGenerationDocuments()` loads the saved completed run's JSON and template, using the profile template for older runs without a saved selection. `parsePdfPackage()` continues reading saved **V1 and V2** documents into the same internal `PdfPackage`; stored V1 records do not need rewriting. `toResumeTemplateData()` feeds the 13 HTML templates.

Local printing opens a background Chrome tab, injects `window.RESUME_DATA`, loads the selected resume and cover-letter template pages, waits for rendering/fonts, and calls `Page.printToPDF` with CSS page sizing and backgrounds. The extension's locally packaged `pdf-lib` parses the **actual generated PDF page tree** before returning printable files:

- Resume: no page limit (removed 2026-11-07); the templates fit it to fewer pages where they can.
- Cover letter: maximum **1 A4 page**.

The existing templates may compact spacing/bullet text. Content is never truncated to meet limits. An oversized PDF throws a clear `DocumentPageLimitError`, detaches/closes the print tab, and stops delivery before any of the three downloads start. It does not retry a different renderer for a content-length failure.

Technical local-print failures, including unreadable PDFs, return no accepted files and fall back to server printing. The artifacts route redirects to `GET /api/pdf/print?for=generation&generationId=...`, which authenticates again. Server Chromium prints the same templates and checks actual PDF page counts against the same limit (cover letter: 1 page). Page-limit errors return HTTP 422 and bypass fallback. Other Chromium failures can use the existing built-in `pdf-lib` renderer, which also enforces page limits.

## Download and finalization safety

Only an accepted pair proceeds to downloading both PDFs and saved `JD.txt`. Files retain the existing `QTS_Resume/<Manager>/<Candidate>/<timestamp>_<Job>_<Company>/` folder scheme and candidate-based filenames. Folder timestamps use Japan time.

The extension waits for every Chrome download to complete before calling finalize. Print failures or interrupted downloads cannot reach successful finalization; partial downloads are cleaned up. If the finalize response is lost, the extension checks server status and keeps files when delivery committed. Uncertain delivery keeps files and stops with a message.

A run marked `completed` has saved valid JSON; it has not yet been delivered. Finalize saves the resume path, plain document text, prompt version and template on the job, marks the job `completed`, and changes the run to `delivered`. The server trusts the extension's download confirmation and cannot independently inspect the user's Downloads folder.

## Implementation references

### Deployment prerequisites

Deploy the built server and reload the updated extension together. The Generation start response advertises numeric `resumeJsonVersion: 2`; the extension stops before sending a prompt if this marker is missing or outdated. This prevents an updated extension from using a stale server's V1 prompt contract.

Explicit prompt selection requires migration `0080_generation_prompt_selection.sql`, which adds the nullable `jobs.generation_prompt_id` foreign key. Verify the intended deployment database has this schema before promotion. Rebuilding or changing a Manager prompt does not apply database migrations.

`node scripts/generation-schema-preflight.cjs` checks the required schema without writes or migration-ledger access, so it can use the restricted runtime role. It reports only a SHA-256 fingerprint of the database host/name for matching the intended migration target; no credentials are printed. For an authorized release, run `--apply` with the migration-owner connection: it applies only migration 0080, with a transaction and lock/statement timeouts, and records its existing Drizzle hash. Apply mode refuses earlier pending migrations, incompatible columns and inconsistent migration history. It is not part of normal application startup.

After deployment, verify the deployed commit and an actual composed prompt. Manager text is loaded separately from the compiled protected contract, so current Manager text alone does not establish that the server build is current.

- Selection/composition: `src/server/generation/manager-prompt.ts`, `generation-prompt.ts`, `generation-format.ts`
- Lifecycle: `src/app/api/extension/generation/{start,complete,artifacts,finalize}/route.ts`
- Identity/target checks and formatting cleanup: `src/server/generation/generation-output-validation.ts`, `clean-documents.ts`
- ChatGPT transport/delivery: `extension/background/service-worker.js`, `extension/shared/generation-chatgpt.js`
- Local printing/counts: `extension/shared/chrome-pdf.js`, `extension/vendor/pdf-lib/`
- V1/V2 parser/adapter: `src/app/pdf/document-data.ts`
- Document loading/filenames: `src/server/generation/generation-documents.ts`, `generation-artifacts.ts`
- Server printing: `src/app/api/pdf/print/route.ts`, `src/server/pdf/{document-pdfs,template-pdf}.ts`, `src/app/pdf/pdf-renderer.ts`
