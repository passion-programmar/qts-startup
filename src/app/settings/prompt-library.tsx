"use client";

// (2026-12-25, the Manager) Super Admin's Prompts tab, redesigned for easier management: every task of
// the global library and every Manager's own prompts are listed on the left; the one picked opens on
// the right, with its prompts as cards (a short preview, Edit, Versions) and New prompt at the top.
import { useState } from "react";
import { AlertTriangle, Check, ChevronDown, Copy, History, Lock, MessageSquareText, Pencil, Plus, Star, X } from "lucide-react";
import { UserAvatar } from "@/app/components/user-avatar";
import { GlobalPromptForm, PromptVersionPicker, type PromptVersion } from "@/app/settings/prompt-forms";
import { Badge } from "@/app/ui/badge";
import { cn } from "@/app/ui/cn";

type Provider = "openai" | "gemini";
type Purpose = "document_generation" | "job_description_evaluation" | "application_answer";

export type LibraryPrompt = {
  id: string;
  promptGroupId: string;
  name: string;
  promptTemplate: string;
  version: number;
  isDefault: boolean;
  // YYYY-MM-DD (UTC), the day this version was saved.
  savedOn: string;
  // Every saved version; only the ChatGPT résumé prompts keep them.
  versions: PromptVersion[];
};

export type PromptTask = {
  key: string;
  provider: Provider;
  purpose: Purpose;
  title: string;
  note?: string;
  prompts: LibraryPrompt[];
};

export type ManagerPrompts = {
  id: string;
  name: string;
  avatarVersion: number | null;
  prompts: { promptGroupId: string; name: string; version: number; promptTemplate: string; savedOn: string; versions: PromptVersion[] }[];
};

const providerLabel = (provider: Provider) => (provider === "openai" ? "ChatGPT" : "Gemini");

function plural(count: number, word: string): string {
  return `${count} ${count === 1 ? word : `${word}s`}`;
}

/** "Dec 20, 2026" from YYYY-MM-DD, the same on the server and in the browser. */
function day(ymd: string): string {
  const date = new Date(`${ymd}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return ymd;
  return new Intl.DateTimeFormat("en", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }).format(date);
}

function initials(name: string): string {
  const words = name.split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? "") + (words.length > 1 ? words[words.length - 1][0] : "")).toUpperCase() || "?";
}

function ProviderBadge({ provider }: { provider: Provider }) {
  return <Badge tone={provider === "openai" ? "success" : "primary"}>{providerLabel(provider)}</Badge>;
}

export function PromptLibrary({ tasks, managers, defaultPromptName }: { tasks: PromptTask[]; managers: ManagerPrompts[]; defaultPromptName: string | null }) {
  const [selected, setSelected] = useState(tasks[0]?.key ?? "");
  const task = tasks.find((item) => item.key === selected);
  const manager = managers.find((item) => `manager:${item.id}` === selected);

  return (
    <div className="grid gap-5 lg:grid-cols-[288px_minmax(0,1fr)] lg:items-start">
      {/* Stays beside the open task while it scrolls, under the sticky Settings tabs. */}
      <nav aria-label="Prompts" className="rounded-card border border-line bg-card p-2 shadow-sm lg:sticky lg:top-[152px]">
        <p className="px-3 pb-1.5 pt-2 text-[11px] font-semibold uppercase tracking-wider text-fg-faint">Global library</p>
        <ul className="space-y-0.5">
          {tasks.map((item) => (
            <li key={item.key}>
              <NavButton
                active={item.key === selected}
                icon={
                  <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg ring-1", item.provider === "openai" ? "bg-success-soft text-success-text ring-success-ring" : "bg-primary-soft text-primary-text ring-primary-ring")}>
                    <MessageSquareText aria-hidden="true" className="size-4" />
                  </span>
                }
                onClick={() => setSelected(item.key)}
                subtitle={`${providerLabel(item.provider)} · ${item.prompts.length ? plural(item.prompts.length, "prompt") : "no prompt yet"}`}
                title={item.title}
                warning={!item.prompts.length}
              />
            </li>
          ))}
        </ul>
        <p className="mt-2 border-t border-line-soft px-3 pb-1.5 pt-4 text-[11px] font-semibold uppercase tracking-wider text-fg-faint">Managers&apos; own</p>
        {managers.length ? (
          <ul className="space-y-0.5">
            {managers.map((item) => (
              <li key={item.id}>
                <NavButton
                  active={`manager:${item.id}` === selected}
                  icon={
                    <UserAvatar
                      className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary-soft text-[11px] font-semibold text-primary-text"
                      initials={initials(item.name)}
                      user={{ id: item.id, displayName: item.name, avatarVersion: item.avatarVersion }}
                    />
                  }
                  onClick={() => setSelected(`manager:${item.id}`)}
                  subtitle={item.prompts.length ? plural(item.prompts.length, "prompt") : "Uses the Global default"}
                  title={item.name}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-3 py-2 text-xs text-fg-muted">No active Managers</p>
        )}
      </nav>

      <div className="min-w-0">
        {task ? <TaskPanel key={task.key} task={task} /> : null}
        {manager ? <ManagerPanel defaultPromptName={defaultPromptName} key={manager.id} manager={manager} /> : null}
      </div>
    </div>
  );
}

function NavButton({ active, icon, title, subtitle, warning = false, onClick }: {
  active: boolean;
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  warning?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      aria-current={active ? "true" : undefined}
      className={cn(
        "relative flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors",
        active ? "bg-primary-soft ring-1 ring-primary-ring" : "hover:bg-subtle",
      )}
      onClick={onClick}
      type="button"
    >
      {icon}
      <span className="min-w-0 flex-1">
        <span className={cn("block text-[13px] font-semibold leading-snug", active ? "text-primary-text" : "text-fg")}>{title}</span>
        <span className="block truncate text-xs text-fg-muted">{subtitle}</span>
      </span>
      {warning ? <AlertTriangle aria-label="No prompt yet" className="size-4 shrink-0 text-warning-text" /> : null}
    </button>
  );
}

/** The {{placeholders}} a task's note names, as chips that copy themselves. */
function Placeholders({ note }: { note: string }) {
  const names = [...new Set([...note.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]))];
  const [copied, setCopied] = useState<string | null>(null);
  if (!names.length) return null;
  return (
    <div className="mt-4 flex flex-wrap items-center gap-1.5">
      <span className="mr-1 text-xs font-medium text-fg-muted">Placeholders</span>
      {names.map((name) => (
        <button
          className="inline-flex items-center gap-1 rounded-md border border-line bg-subtle px-2 py-0.5 font-mono text-[11px] text-fg-soft transition hover:border-primary-ring hover:text-primary-text"
          key={name}
          onClick={() => {
            void navigator.clipboard?.writeText(`{{${name}}}`);
            setCopied(name);
            setTimeout(() => setCopied((value) => (value === name ? null : value)), 1500);
          }}
          title={`Copy {{${name}}}`}
          type="button"
        >
          {`{{${name}}}`}
          {copied === name ? <Check aria-hidden="true" className="size-3 text-success-text" /> : <Copy aria-hidden="true" className="size-3 opacity-50" />}
        </button>
      ))}
    </div>
  );
}

function TaskPanel({ task }: { task: PromptTask }) {
  const [creating, setCreating] = useState(false);
  // A prompt was added: the New prompt box closes (its form starts empty next time).
  const [shownCount, setShownCount] = useState(task.prompts.length);
  if (shownCount !== task.prompts.length) {
    setShownCount(task.prompts.length);
    setCreating(false);
  }
  const resumePrompts = task.purpose === "document_generation";

  return (
    <section aria-label={task.title} className="space-y-4">
      <header className="rounded-card border border-line bg-card p-5 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-semibold tracking-tight text-fg">{task.title}</h2>
              <ProviderBadge provider={task.provider} />
            </div>
            <p className="mt-1 text-[13px] text-fg-muted">
              {plural(task.prompts.length, "prompt")}
              {resumePrompts ? " · A Manager without prompts of their own uses the Global default." : null}
            </p>
          </div>
          <button
            aria-expanded={creating}
            className={cn(
              "inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold transition",
              creating ? "bg-primary-soft text-primary-text ring-1 ring-primary-ring" : "bg-primary text-white shadow-sm shadow-indigo-500/25 hover:bg-indigo-700",
            )}
            onClick={() => setCreating((value) => !value)}
            type="button"
          >
            {creating ? <X aria-hidden="true" className="size-3.5" /> : <Plus aria-hidden="true" className="size-3.5" />}
            {creating ? "Cancel" : "New prompt"}
          </button>
        </div>
        {task.note ? (
          <>
            <Placeholders note={task.note} />
            <details className="group/note mt-3">
              <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-xs font-medium text-primary-text [&::-webkit-details-marker]:hidden">
                How QTS uses this prompt
                <ChevronDown aria-hidden="true" className="size-3.5 transition group-open/note:rotate-180" />
              </summary>
              <p className="mt-2 rounded-lg bg-subtle px-3 py-2.5 text-xs leading-5 text-fg-muted">{task.note}</p>
            </details>
          </>
        ) : null}
      </header>

      {creating ? (
        <div className="rounded-card border border-primary-ring bg-card p-5 shadow-sm sm:p-6">
          <h3 className="mb-3 text-sm font-semibold text-fg">New {providerLabel(task.provider)} prompt</h3>
          <GlobalPromptForm name="" promptTemplate="" provider={task.provider} purpose={task.purpose} showHeading={false} />
        </div>
      ) : null}

      {task.prompts.length ? (
        task.prompts.map((prompt) => <PromptCard key={prompt.id} prompt={prompt} task={task} />)
      ) : creating ? null : (
        <div className="rounded-card border border-dashed border-line px-6 py-12 text-center">
          <AlertTriangle aria-hidden="true" className="mx-auto size-6 text-warning-text" />
          <p className="mt-3 text-sm font-semibold text-fg">No prompt for this task yet</p>
          <p className="mt-1 text-xs text-fg-muted">Add one with New prompt.</p>
        </div>
      )}
    </section>
  );
}

function PromptCard({ prompt, task }: { prompt: LibraryPrompt; task: PromptTask }) {
  const [open, setOpen] = useState<"edit" | "versions" | null>(null);
  const toggle = (which: "edit" | "versions") => setOpen((value) => (value === which ? null : which));
  return (
    <article className={cn("rounded-card border bg-card shadow-sm transition-colors", open ? "border-primary-ring" : "border-line")}>
      <div className="p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[15px] font-semibold text-fg">{prompt.name}</h3>
              <Badge>v{prompt.version}</Badge>
              {prompt.isDefault ? (
                <Badge tone="primary">
                  <Star aria-hidden="true" className="size-3 fill-current" />
                  Global default
                </Badge>
              ) : null}
            </div>
            <p className="mt-1 text-xs text-fg-muted">Saved {day(prompt.savedOn)}</p>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            <CardButton active={open === "edit"} icon={Pencil} label="Edit" onClick={() => toggle("edit")} />
            {prompt.versions.length ? (
              <CardButton active={open === "versions"} icon={History} label={`Versions (${prompt.versions.length})`} onClick={() => toggle("versions")} />
            ) : null}
          </div>
        </div>
        {open === "edit" ? (
          <div className="mt-4 border-t border-line-soft pt-4">
            <GlobalPromptForm
              isDefault={prompt.isDefault}
              name={prompt.name}
              promptGroupId={prompt.promptGroupId}
              promptTemplate={prompt.promptTemplate}
              provider={task.provider}
              purpose={task.purpose}
              showHeading={false}
              version={prompt.version}
            />
          </div>
        ) : open === "versions" ? (
          <div className="mt-4 border-t border-line-soft pt-4">
            <PromptVersionPicker bare versions={prompt.versions} />
          </div>
        ) : (
          <TemplatePreview template={prompt.promptTemplate} />
        )}
      </div>
    </article>
  );
}

function CardButton({ active, icon: Icon, label, onClick }: { active: boolean; icon: typeof Pencil; label: string; onClick: () => void }) {
  return (
    <button
      aria-expanded={active}
      className={cn(
        "inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition",
        active ? "bg-primary-soft text-primary-text ring-1 ring-primary-ring" : "bg-card text-fg-soft ring-1 ring-line hover:bg-subtle",
      )}
      onClick={onClick}
      type="button"
    >
      {active ? <X aria-hidden="true" className="size-3.5" /> : <Icon aria-hidden="true" className="size-3.5" />}
      {active ? "Close" : label}
    </button>
  );
}

/** The first lines of a prompt, so cards can be told apart without opening them. */
function TemplatePreview({ template }: { template: string }) {
  return (
    // The clamp sits inside the padded box, so no part of a fourth line shows.
    <div className="mt-4 rounded-lg border border-line-soft bg-subtle px-3.5 py-2.5">
      <pre className="line-clamp-3 whitespace-pre-wrap font-mono text-[11px] leading-5 text-fg-muted">{template}</pre>
    </div>
  );
}

function ManagerPanel({ manager, defaultPromptName }: { manager: ManagerPrompts; defaultPromptName: string | null }) {
  return (
    <section aria-label={`${manager.name}'s prompts`} className="space-y-4">
      <header className="flex flex-wrap items-center gap-4 rounded-card border border-line bg-card p-5 shadow-sm sm:p-6">
        <UserAvatar
          className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary-soft text-sm font-semibold text-primary-text"
          initials={initials(manager.name)}
          user={{ id: manager.id, displayName: manager.name, avatarVersion: manager.avatarVersion }}
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold tracking-tight text-fg">{manager.name}&apos;s prompts</h2>
            <Badge>
              <Lock aria-hidden="true" className="size-3" />
              Read only
            </Badge>
          </div>
          <p className="mt-1 text-[13px] text-fg-muted">
            {manager.prompts.length
              ? `${plural(manager.prompts.length, "ChatGPT prompt")} written on their Prompts page. Only ${manager.name} can change them.`
              : `None of their own, so their résumés use the Global default${defaultPromptName ? `, “${defaultPromptName}”` : ""}.`}
          </p>
        </div>
      </header>
      {manager.prompts.map((prompt) => (
        <ManagerPromptCard key={prompt.promptGroupId} prompt={prompt} />
      ))}
    </section>
  );
}

function ManagerPromptCard({ prompt }: { prompt: ManagerPrompts["prompts"][number] }) {
  const [open, setOpen] = useState(false);
  const active = prompt.versions.find((version) => version.isActive);
  return (
    <article className={cn("rounded-card border bg-card p-5 shadow-sm sm:p-6", open ? "border-primary-ring" : "border-line")}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[15px] font-semibold text-fg">{prompt.name}</h3>
            <Badge>v{prompt.version}</Badge>
          </div>
          <p className="mt-1 text-xs text-fg-muted">Saved {day(active?.savedOn ?? prompt.savedOn)}</p>
        </div>
        <CardButton active={open} icon={History} label={`Versions (${prompt.versions.length})`} onClick={() => setOpen((value) => !value)} />
      </div>
      {open ? (
        <div className="mt-4 border-t border-line-soft pt-4">
          <PromptVersionPicker bare readOnly versions={prompt.versions} />
        </div>
      ) : (
        <TemplatePreview template={prompt.promptTemplate} />
      )}
    </article>
  );
}
