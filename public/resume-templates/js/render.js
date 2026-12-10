/* =============================================================================
   QTS resume renderer · render.js
   Turns one JSON file into a resume (resume.html) or its matching cover
   letter (cover-letter.html) and applies a template. No dependencies. Data
   is inserted with textContent only, never innerHTML, and links are limited
   to http(s) and mailto.

   Where the data comes from (first match wins)
     1. window.RESUME_DATA, set by a PDF service before this script runs
     2. <script type="application/json" id="resume-data"> in the page
     3. ?data=local       JSON loaded earlier with "Load JSON" (browser storage)
        ?data=<path>      a JSON file on the same site, e.g. data/sample-rtl.json
     4. data/default.json (the default sample; data/sample-full.json is the test sample)

   Settings, lowest to highest priority
     template defaults (js/templates.js) → data.theme → URL parameters
   URL parameters use the theme names: template, titleStyle, skillsLayout,
   accentColor (hex, # optional), keywordColor, density, paper, embed=1 ...

   When the page is ready to print, <html> gets data-render-state="ready",
   data-pages (estimated page count) and, if needed, data-warnings.
   Programmatic use: await window.renderResume(data, { template: "classic" })

   ?embed=1&view=pages is the Resume page preview: the document is shown as
   its printed pages, one sheet each (see "Page view" below).
   ========================================================================== */
(() => {
  "use strict";

  const TEMPLATES = window.RESUME_TEMPLATES || [];
  const ACTIVE_TEMPLATE_IDS = window.ACTIVE_RESUME_TEMPLATE_IDS;
  if (!Array.isArray(ACTIVE_TEMPLATE_IDS)) {
    throw new Error("The active resume template list is missing.");
  }
  const ACTIVE_TEMPLATES = ACTIVE_TEMPLATE_IDS.map((id) => TEMPLATES.find((template) => template.id === id));
  if (ACTIVE_TEMPLATES.some((template) => !template)) {
    throw new Error("An active resume template is missing from the template registry.");
  }
  const OPTIONS = window.RESUME_OPTIONS || {};
  const DEFAULT_TEMPLATE = "elegant";
  const DEFAULT_DATA_URL = "data/default.json";
  const STORAGE_KEY = "qts-resume:data";
  const SKILL_MAX_LENGTH = 40;
  const FONT_SCALE_MIN = 0.95;
  const FONT_SCALE_MAX = 1.15;
  // Automatic fitting aims for two pages, then retains the reduced layout on any extra pages
  // (shrinkToFit): text no larger than FIT_TEXT_PT, 6pt section gaps, line height FIT_LEADING,
  // text MIN_TEXT_PT, side margins FIT_SIDE_MARGIN_MM, stopping as soon as the résumé fits.
  const FIT_TEXT_PT = 10.5;
  const FIT_LEADING = 1.15;
  const MIN_TEXT_PT = 10;
  // Page margins live on the page itself (the page view measures with them) and in @page,
  // which cannot read custom properties.
  const BASE_MARGINS_MM = Object.freeze({ top: 12, inline: 10, bottom: 11 });
  const FIT_SIDE_MARGIN_MM = 8;
  // The compact density's spacing (base.css section 12), kept no larger than a Manager's own values.
  const COMPACT_TOKENS = ["--leading-body", "--space-header", "--space-section", "--space-title", "--space-item", "--space-bullet"];
  // font-size too: body text takes its size from <body> (base.css), so the résumé needs its own.
  const SHRINK_PROPERTIES = ["--text-bullet", "--text-body", "--text-meta", "font-size", "--ats-space", ...COMPACT_TOKENS];

  // One-time layout settings from the Resume page (src/app/pdf/layout-settings.ts), in the
  // document's theme: [token, unit, min, max]. They replace the template's values for this render.
  const LAYOUT_TOKENS = Object.freeze({
    nameSize: ["--text-name", "pt", 4, 72],
    headlineSize: ["--text-headline", "pt", 4, 40],
    contactSize: ["--text-contact", "pt", 4, 30],
    sectionSize: ["--text-section", "pt", 4, 40],
    itemSize: ["--text-item", "pt", 4, 40],
    bodySize: ["--text-body", "pt", 4, 40],
    bulletSize: ["--text-bullet", "pt", 4, 40],
    metaSize: ["--text-meta", "pt", 4, 30],
    sectionGap: ["--space-section", "pt", 0, 60],
    itemGap: ["--space-item", "pt", 0, 60],
    titleGap: ["--space-title", "pt", 0, 40],
    headerGap: ["--space-header", "pt", 0, 60],
    bulletGap: ["--space-bullet", "pt", 0, 30],
    lineHeight: ["--leading-body", "", 0.8, 3],
  });
  const LAYOUT_MARGINS = Object.freeze({ marginTop: "top", marginSide: "inline", marginBottom: "bottom" });
  const FIT_TARGETS = ["auto", "1", "2", "3", "4", "5"];
  // This render's settings (applyDocumentSettings): the Manager's values by token, page margins in
  // mm, the smallest text fitting may use, and the page target.
  let layoutValues = {};
  let marginsMm = { ...BASE_MARGINS_MM };
  let customMargins = false;
  let minTextPt = MIN_TEXT_PT;
  let fitTarget = "auto";

  const layoutNumber = (theme, key, min, max) => {
    const raw = theme[key];
    if (raw === undefined || raw === null || raw === "") return null;
    const value = Number(raw);
    return Number.isFinite(value) && value >= min && value <= max ? value : null;
  };

  let DOCUMENT = document.body.dataset.document === "cover-letter" ? "cover-letter" : "resume";
  const COVER_LETTER_PAGE_LIMIT = 1;

  const FALLBACK_SETTINGS = {
    headerAlign: "start",
    contactStyle: "inline",
    titleStyle: "rule",
    titleCase: "upper",
    datePosition: "inline",
    bulletStyle: "disc",
    itemStyle: "plain",
    summaryStyle: "plain",
    skillsLayout: "rows",
    skillDetail: "bracket",
    letterLayout: "block",
    dateFormat: "month",
    density: "auto",
  };

  const DEFAULT_LABELS = {
    summary: "Summary",
    email: "Email",
    phone: "Phone",
    location: "Location",
    linkedin: "LinkedIn",
    website: "Website",
    listSeparator: ", ",
    page: "Page",
    of: "of",
    subject: "Application for",
    dear: "Dear",
    greeting: "Dear Hiring Manager,",
    closing: "Kind regards,",
    // Row labels of the "grid" letter layout.
    letterDate: "Date",
    letterTo: "To",
    letterSubject: "Re",
  };

  let root = document.documentElement;
  const params = new URLSearchParams(location.search);
  let mount = document.getElementById("resume-root");
  let styleRoot = document.head;
  let directRenderMode = window.QTS_RESUME_DIRECT_RENDER === true;
  let scopeDirectStyle = null;
  let currentData = null;
  let renderCount = 0;
  const PAGES_VIEW = params.get("embed") === "1" && params.get("view") === "pages";
  const PAGE_NUMBER_FONT = '8pt "QTS Arial"';


  /* ---------- Value helpers ---------- */

  const text = (value) => (typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "");
  const list = (value) => (Array.isArray(value) ? value : []);
  const object = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : {});

  function safeUrl(value) {
    const raw = text(value);
    if (!raw) return "";
    try {
      const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(raw) ? raw : `https://${raw}`);
      return url.protocol === "https:" || url.protocol === "http:" ? url.href : "";
    } catch {
      return "";
    }
  }

  const displayUrl = (url) => url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");

  const cssString = (value) => `"${String(value).replace(/["\\]/g, "\\$&").replace(/[\r\n]+/g, " ")}"`;

  const slug = (value) =>
    value.toLowerCase().normalize("NFKD").replace(/[^a-z\d]+/g, "-").replace(/^-+|-+$/g, "");

  const hexColor = (value) => {
    const raw = text(value).replace(/^#?/, "#");
    return /^#([\da-f]{3}|[\da-f]{6})$/i.test(raw) ? raw : "";
  };

  function el(tag, className, content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.textContent = content;
    return node;
  }

  function anchor(href, label) {
    const link = el("a", "", label);
    link.href = href;
    return link;
  }

  // Appends text, turning **keyword** into <strong class="keyword">, and keeps
  // each hyphenated word on one line (keepHyphenatedWords). Nothing else is
  // wrapped: Chrome prints the space next to an inline element as a piece of
  // its own, which some ATS parsers drop, joining the words.
  function rich(node, value) {
    value.split(/(\*\*[^*]+?\*\*)/g).forEach((part) => {
      if (!part) return;
      const keyword = /^\*\*([^*]+?)\*\*$/.exec(part);
      // Bold phrases too: "**… cloud-native …**" must not break after its hyphen either.
      if (keyword) node.append(keepHyphenatedWords(el("strong", "keyword"), keyword[1]));
      else keepHyphenatedWords(node, part);
    });
    return node;
  }

  // "cross-functional", "Domain-Driven" in a no-wrap span (base.css .nobr). Chrome
  // otherwise breaks the line after the hyphen, and reading-order text extraction
  // (most ATS) then drops the hyphen: "crossfunctional". Verified with pdftotext
  // in both reading and raw order on all 13 templates. (A WORD JOINER instead
  // leaks into the PDF text and breaks keyword matching.) Only words up to
  // NOBR_MAX_CHARACTERS: a longer chain could be wider than a line and, unable to
  // break, run past the margin, where Chrome's print drops it; it wraps normally.
  const NOBR_MAX_CHARACTERS = 40;
  function keepHyphenatedWords(node, value) {
    value.split(/([\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)+)/u).forEach((part, index) => {
      if (!part) return;
      node.append(index % 2 && part.length <= NOBR_MAX_CHARACTERS ? el("span", "nobr", part) : part);
    });
    return node;
  }


  /* ---------- Normalise: same structure, clean values ---------- */

  function normaliseSkill(entry) {
    const source = typeof entry === "string" ? { name: entry } : object(entry);
    return { name: text(source.name), detail: text(source.detail) };
  }

  // The same date format as src/app/pdf/document-data.ts: "2025-04" -> "Apr 2025",
  // "present" -> "Present", joined as "Apr 2025 – Present".
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function monthText(value) {
    const raw = text(value);
    if (/^(present|current|now)$/i.test(raw)) return "Present";
    const match = /^(\d{4})-(\d{1,2})(?:-\d{1,2})?$/.exec(raw);
    if (match) return MONTHS[Number(match[2]) - 1] ? `${MONTHS[Number(match[2]) - 1]} ${match[1]}` : "";
    return /^\d{4}$/.test(raw) ? raw : "";
  }
  function dateRange(startDate, endDate) {
    const start = monthText(startDate);
    const end = monthText(endDate);
    return start && end && start !== end ? `${start} – ${end}` : start || end;
  }

  // dateFormat "numeric": each month and year in the entry's date text prints as "03/2024"
  // ("Mar 2024 – Present" → "03/2024 – Present"); every other word stays as written.
  const MONTH_YEAR =
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{4})\b/gi;
  // dateFormat "month-hyphen" (Template 16, as Enhancv): "Mar 2024 - Present", a month name and a
  // plain hyphen between the dates ("03/2024 – Present" → "Mar 2024 - Present").
  function entryDates(item, settings) {
    if (!item.dateRange) return item.dateRange;
    if (settings.dateFormat === "month-hyphen") {
      return item.dateRange
        .replace(/\b(0?[1-9]|1[0-2])\/(\d{4})\b/g, (_, month, year) => `${MONTHS[Number(month) - 1]} ${year}`)
        .replace(/\s*[–—]\s*/g, " - ");
    }
    if (settings.dateFormat !== "numeric") return item.dateRange;
    return item.dateRange.replace(MONTH_YEAR, (_, month, year) => {
      const index = MONTHS.findIndex((name) => name.toLowerCase() === month.slice(0, 3).toLowerCase());
      return `${String(index + 1).padStart(2, "0")}/${year}`;
    });
  }

  function normaliseItem(item) {
    const source = object(item);
    const entries = list(source.bullets);
    return {
      heading: text(source.heading),
      focus: list(source.focus).map(text).filter(Boolean).slice(0, 6),
      subheading: text(source.subheading),
      location: text(source.location),
      workMode: text(source.workMode),
      dateRange: text(source.dateRange) || dateRange(source.startDate, source.endDate),
      description: text(source.description),
      link: safeUrl(source.link),
      // Standard items show bullets as sentences; skills keep name + detail.
      bullets: entries
        .map(normaliseSkill)
        .filter((skill) => skill.name)
        .map((skill) => (skill.detail ? `${skill.name} (${skill.detail})` : skill.name)),
      skills: entries.map(normaliseSkill).filter((skill) => skill.name),
    };
  }

  const hasContent = (item) =>
    Boolean(item.heading || item.subheading || item.dateRange || item.description || item.link || item.bullets.length);

  // A section is treated as skills when it is marked type "skills", or when
  // every item is only a heading plus short entries (grouped or flat lists).
  function looksLikeSkills(items) {
    return items.every(
      (item) =>
        item.skills.length &&
        !item.subheading &&
        !item.dateRange &&
        !item.description &&
        !item.link &&
        item.skills.every((skill) => skill.detail || skill.name.length <= SKILL_MAX_LENGTH)
    );
  }

  function normaliseSection(section, index) {
    const source = object(section);
    const title = text(source.title);
    const items = list(source.items).map(normaliseItem).filter(hasContent);
    const requested = ["standard", "skills"].includes(source.type) ? source.type : "auto";
    return {
      key: (text(source.id) || slug(title) || `section-${index + 1}`).toLowerCase(),
      title,
      items,
      type: requested === "auto" ? (looksLikeSkills(items) ? "skills" : "standard") : requested,
    };
  }

  function normaliseLetter(raw) {
    const source = object(raw);
    const recipient = object(source.recipient);
    const address = Array.isArray(recipient.address) ? recipient.address : text(recipient.address).split(/\r?\n/);
    return {
      date: text(source.date),
      recipient: {
        name: text(recipient.name),
        title: text(recipient.title),
        company: text(recipient.company),
        address: address.map(text).filter(Boolean),
      },
      subject: text(source.subject),
      greeting: text(source.greeting),
      paragraphs: list(source.paragraphs).map(text).filter(Boolean),
      closing: text(source.closing),
      signature: text(source.signature),
    };
  }

  function normalise(raw) {
    const data = object(raw);
    const letterCandidate = object(object(data.coverLetter).candidate);
    const source =
      DOCUMENT === "cover-letter" && Object.keys(letterCandidate).length
        ? letterCandidate
        : object(data.candidate);
    const resumeSource = object(data.resume);
    const warnings = [];

    const candidate = {
      fullName: text(source.fullName),
      email: text(source.email),
      phone: text(source.phone),
      // A cover letter shows the résumé's City, Country (2026-12-10), also for letters generated
      // earlier with the full street address.
      location: text(object(data.candidate).location) || text(source.location),
      headline: text(source.headline),
      linkedinUrl: safeUrl(source.linkedinUrl),
      links: list(source.links)
        .map((link) => (typeof link === "string" ? { url: link } : object(link)))
        .map((link) => ({ label: text(link.label), url: safeUrl(link.url) }))
        .filter((link) => link.url),
    };

    const resume = {
      targetRole: text(resumeSource.targetRole),
      targetCompany: text(resumeSource.targetCompany),
      summary: text(resumeSource.summary),
      sections: list(resumeSource.sections)
        .map(normaliseSection)
        .filter((section) => section.title && section.items.length),
    };

    if (!candidate.fullName) warnings.push("candidate.fullName is required.");
    if (!candidate.email) warnings.push("candidate.email is required.");
    if (!resume.targetRole) warnings.push("resume.targetRole is required.");
    if (DOCUMENT === "resume" && !resume.sections.length) {
      warnings.push("resume.sections needs at least one section with a title and items.");
    }

    const coverLetter = normaliseLetter(data.coverLetter);
    if (DOCUMENT === "cover-letter" && !coverLetter.paragraphs.length) {
      warnings.push("coverLetter.paragraphs is empty.");
    }

    return { candidate, resume, coverLetter, theme: object(data.theme), warnings };
  }


  /* ---------- Settings ---------- */

  function resolveTemplate(requested, warnings) {
    const id = text(requested);
    const match = TEMPLATES.find((template) => template.id === id);
    if (match) return match;
    if (id) warnings.push(`Unknown template "${id}"; using "${DEFAULT_TEMPLATE}".`);
    return TEMPLATES.find((template) => template.id === DEFAULT_TEMPLATE) || { id: DEFAULT_TEMPLATE, defaults: {} };
  }

  function resolveSettings(template, theme, overrides, warnings) {
    const settings = { ...FALLBACK_SETTINGS, ...template.defaults };
    for (const source of [theme, overrides]) {
      for (const [key, option] of Object.entries(OPTIONS)) {
        const value = text(source[key]);
        if (!value) continue;
        if (option.values.includes(value)) settings[key] = value;
        else warnings.push(`Ignored ${key} "${value}"; expected ${option.values.join(", ")}.`);
      }
    }
    return settings;
  }

  const urlOverrides = () => Object.fromEntries([...params.entries()].filter(([key]) => key !== "data" && key !== "embed"));

  function applyDocumentSettings(theme, labels, template) {
    // A document fitted earlier on this page (template switch, embedded preview) may have left its
    // 8mm side margins (setDenseMargins); each render starts from the template's own margins.
    styleRoot.querySelector("#resume-dense-margins")?.remove();
    root.lang = text(theme.language) || "en";
    root.dir = ["ltr", "rtl", "auto"].includes(theme.direction) ? theme.direction : "ltr";

    const tokens = {
      "--color-accent": hexColor(theme.accentColor),
      "--color-keyword": hexColor(theme.keywordColor),
      "--date-separator": theme.contentConsistency === "uniform" ? cssString(theme.dateSeparator || "–") : "",
      "--font-body": OPTIONS.fontFamily && OPTIONS.fontFamily.values.includes(theme.fontFamily) ? `var(--font-${theme.fontFamily})` : "",
      "--font-heading":
        OPTIONS.headingFont && OPTIONS.headingFont.values.includes(theme.headingFont) ? `var(--font-${theme.headingFont})` : "",
    };
    const scale = Number(theme.fontScale);
    if (Number.isFinite(scale) && scale > 0) {
      tokens["--font-scale"] = String(Math.min(Math.max(scale, FONT_SCALE_MIN), FONT_SCALE_MAX));
    }
    const letter = text(theme.paper).toLowerCase() === "letter";
    tokens["--page-width"] = letter ? "215.9mm" : "";
    tokens["--page-height"] = letter ? "279.4mm" : "";
    // One-time layout settings: each replaces the template's value, or is cleared when not given.
    layoutValues = {};
    for (const [key, [token, unit, min, max]] of Object.entries(LAYOUT_TOKENS)) {
      const value = layoutNumber(theme, key, min, max);
      tokens[token] = value === null ? "" : `${value}${unit}`;
      if (value !== null) layoutValues[token] = value;
    }
    marginsMm = { ...BASE_MARGINS_MM };
    customMargins = false;
    // A template's own margins (js/templates.js) replace the base ones; the Manager's values still win.
    const templateMargins = object(template && template.margins);
    for (const side of ["top", "inline", "bottom"]) {
      const value = Number(templateMargins[side]);
      if (Number.isFinite(value) && value >= 0 && value <= 60) {
        marginsMm[side] = value;
        customMargins = true;
      }
    }
    for (const [key, side] of Object.entries(LAYOUT_MARGINS)) {
      const value = layoutNumber(theme, key, 0, 60);
      if (value !== null) {
        marginsMm[side] = value;
        customMargins = true;
      }
    }
    for (const side of ["top", "inline", "bottom"]) {
      tokens[`--page-margin-${side}`] = customMargins ? `${marginsMm[side]}mm` : "";
    }
    minTextPt = layoutNumber(theme, "minTextSize", 4, 20) ?? MIN_TEXT_PT;
    fitTarget = FIT_TARGETS.includes(String(theme.fitPages)) ? String(theme.fitPages) : "auto";
    for (const [name, value] of Object.entries(tokens)) {
      if (value) root.style.setProperty(name, value);
      else root.style.removeProperty(name);
    }
    if (!(Number.isFinite(scale) && scale > 0)) root.style.removeProperty("--font-scale");

    // @page cannot read custom properties, so paper size and page-number
    // wording are written as a small runtime stylesheet.
    const rules = [];
    if (theme.contentConsistency === "uniform") {
      rules.push(
        '.doc--uniform-content :is(.candidate-name, .candidate-headline, .section-title, .item-heading, .skill-group-title, .letter-subject) { text-transform: none !important; }'
      );
    }
    if (letter) rules.push("@page { size: letter; }");
    if (customMargins) rules.push(`@page { margin: ${marginsMm.top}mm ${marginsMm.inline}mm ${marginsMm.bottom}mm; }`);
    // Page numbers only when asked for: an ATS reads "Page 2 of 2" in the
    // middle of the entry that runs onto page 2.
    if (theme.showPageNumbers !== true) {
      rules.push("@page { @bottom-right { content: none; } }");
    } else if (labels.page !== DEFAULT_LABELS.page || labels.of !== DEFAULT_LABELS.of) {
      rules.push(
        `@page { @bottom-right { content: ${cssString(labels.page)} " " counter(page) " " ${cssString(labels.of)} " " counter(pages); } }`
      );
    }
    runtimeStyle().textContent = rules.join("\n");
    if (directRenderMode && scopeDirectStyle) scopeDirectStyle(runtimeStyle());
  }

  function runtimeStyle() {
    let style = styleRoot.querySelector("#resume-runtime-style");
    if (!style) {
      style = el("style");
      style.id = "resume-runtime-style";
      styleRoot.append(style);
    }
    return style;
  }

  async function loadTemplate(id) {
    if (directRenderMode) {
      const current = styleRoot.querySelector("#template-css");
      if (current?.dataset.templateId === id) return;
      const response = await fetch(`/resume-templates/templates/${id}.css`);
      if (!response.ok) throw new Error(`The ${id} resume template stylesheet could not be loaded.`);
      const style = el("style");
      style.id = "template-css";
      style.textContent = await response.text();
      styleRoot.insertBefore(style, current || runtimeStyle());
      try {
        if (scopeDirectStyle) scopeDirectStyle(style);
      } catch (reason) {
        style.remove();
        throw reason;
      }
      style.dataset.templateId = id;
      current?.remove();
      return;
    }
    const href = `templates/${id}.css`;
    const current = styleRoot.querySelector("#template-css");
    if (current && current.getAttribute("href") === href) return Promise.resolve();
    return new Promise((resolve) => {
      const link = el("link");
      link.rel = "stylesheet";
      link.href = href;
      link.onload = link.onerror = () => {
        if (current) current.remove();
        link.id = "template-css";
        resolve();
      };
      // Before the runtime style, so runtime @page rules keep the last word.
      styleRoot.insertBefore(link, runtimeStyle());
    });
  }

  function setMetadata(candidate, resume) {
    if (directRenderMode) return;
    const kind = DOCUMENT === "resume" ? "Resume" : "Cover Letter";
    document.title = [candidate.fullName, resume.targetRole, kind].filter(Boolean).join(" – ");
    const description = document.querySelector('meta[name="description"]');
    if (description) {
      const target = resume.targetCompany ? ` at ${resume.targetCompany}` : "";
      description.content = `${kind} of ${candidate.fullName} for ${resume.targetRole}${target}`;
    }
    const author = document.querySelector('meta[name="author"]');
    if (author) author.content = candidate.fullName;
  }


  /* ---------- Shared markup ---------- */

  function renderHeader(candidate, resume, settings, labels) {
    const header = el("header", "resume-header");
    header.append(el("h1", "candidate-name", candidate.fullName));

    // headline is optional; the required target role fills the line instead.
    const headline = candidate.headline || resume.targetRole;
    if (headline) header.append(el("p", "candidate-headline", headline));

    // field names the item (li data-field), so a template can draw an icon before it in CSS.
    // Every template (2026-12-10): location, email, LinkedIn, phone, then other links.
    const fields = [
      candidate.location && { field: "location", label: labels.location, value: candidate.location },
      candidate.email && { field: "email", label: labels.email, value: anchor(`mailto:${candidate.email}`, candidate.email) },
      candidate.linkedinUrl && { field: "linkedin", label: labels.linkedin, value: anchor(candidate.linkedinUrl, displayUrl(candidate.linkedinUrl)) },
      candidate.phone && { field: "phone", label: labels.phone, value: candidate.phone },
      ...candidate.links.map((link) => ({ field: "link", label: link.label || labels.website, value: anchor(link.url, displayUrl(link.url)) })),
    ].filter(Boolean);
    if (contactOrder) {
      const rank = (field) => (contactOrder.includes(field) ? contactOrder.indexOf(field) : contactOrder.length);
      fields.sort((a, b) => rank(a.field) - rank(b.field));
    }

    if (fields.length) {
      const contactList = el("ul", "contact-list");
      // Values only, never "Email:" / "Phone:" labels: a shorter line fits at the normal size.
      fields.forEach(({ field, value }) => {
        const item = el("li");
        item.dataset.field = field;
        // <bdi> keeps a phone number or email left-to-right inside an RTL document.
        const isolated = el("bdi");
        isolated.append(value);
        item.append(isolated);
        contactList.append(item);
      });
      const address = el("address", "contact");
      address.append(contactList);
      header.append(address);
    }
    return header;
  }

  function createDocument(kind, settings) {
    const article = el("article", `doc ${kind} sheet`);
    for (const [key, value] of Object.entries(settings)) {
      if (key in OPTIONS && key !== "fontFamily" && key !== "headingFont" && key !== "density") {
        article.setAttribute(`data-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, value);
      }
    }
    return article;
  }

  function nodeKey(node) {
    if (node.nodeType !== 1) return "";
    return node.getAttribute("data-section") || node.id || "";
  }

  function canReuseNode(current, next) {
    if (!current || current.nodeType !== next.nodeType) return false;
    if (current.nodeType !== 1 || current.localName !== next.localName) return current.nodeType !== 1;
    return nodeKey(current) === nodeKey(next);
  }

  function reconcileNode(current, next) {
    if (current.nodeType === 3 || current.nodeType === 8) {
      if (current.nodeValue !== next.nodeValue) current.nodeValue = next.nodeValue;
      return;
    }
    if (current.nodeType !== 1) return;

    for (const attribute of Array.from(current.attributes)) {
      if (!next.hasAttribute(attribute.name)) current.removeAttribute(attribute.name);
    }
    for (const attribute of Array.from(next.attributes)) {
      if (current.getAttribute(attribute.name) !== attribute.value) {
        current.setAttribute(attribute.name, attribute.value);
      }
    }

    let cursor = current.firstChild;
    for (const nextChild of Array.from(next.childNodes)) {
      let match = canReuseNode(cursor, nextChild) ? cursor : null;
      const key = nodeKey(nextChild);
      if (!match && key) {
        for (let candidate = cursor?.nextSibling; candidate; candidate = candidate.nextSibling) {
          if (canReuseNode(candidate, nextChild)) {
            match = candidate;
            break;
          }
        }
      }
      if (!match) {
        match = nextChild.cloneNode(true);
        current.insertBefore(match, cursor);
      } else {
        if (match !== cursor) current.insertBefore(match, cursor);
        reconcileNode(match, nextChild);
      }
      cursor = match.nextSibling;
    }
    while (cursor) {
      const following = cursor.nextSibling;
      cursor.remove();
      cursor = following;
    }
  }


  /* ---------- Resume ---------- */

  // A character for text readers only (ATS): real text, drawn transparent (base.css .ats-sep). Real
  // text, not CSS content, so the exact-text templates lay it out with the rest.
  function atsSeparator(character) {
    const mark = el("span", "ats-sep", character);
    mark.setAttribute("aria-hidden", "true");
    return mark;
  }

  function renderSection(title, id, modifier) {
    const section = el("section", modifier ? `section ${modifier}` : "section");
    section.setAttribute("aria-labelledby", id);
    const heading = el("h2", "section-title", title);
    heading.id = id;
    section.append(heading);
    return section;
  }

  // entryLayout A-G (js/templates.js): the entry's parts arranged in lines. Every
  // separator is real text, so the extracted text reads "Role | Focus | Company".
  function entryLines(item, settings) {
    const role = () => (item.heading ? [el("h3", "item-heading", item.heading)] : []);
    const company = () => (item.subheading ? [el("span", "item-company", item.subheading)] : []);
    const detail = (value) => el("span", "entry-detail", value);
    const when = entryDates(item, settings);
    const dates = (prefix = "", suffix = "") => (when ? [el("span", "item-date", `${prefix}${when}${suffix}`)] : []);
    const joined = (parts, separator) => parts.filter(Boolean).join(separator);
    const place = joined([item.location, item.workMode], " | ");

    switch (settings.entryLayout) {
      case "A": {
        const where = joined([item.subheading, item.location], ", ");
        // A role that already holds " | " ("Engineer | AWS | Python") takes " – " before the company,
        // so a reader can tell the company from the role's own parts (2026-12-10).
        const joiner = /\s\|\s/.test(item.heading || "") ? " – " : " | ";
        const tail = where ? `${joiner}${where}${item.workMode ? ` (${item.workMode})` : ""}` : item.workMode ? `${joiner}${item.workMode}` : "";
        return [[[...role(), ...(tail ? [detail(tail)] : [])], dates()]];
      }
      case "B": {
        const second = [...company()];
        const rest = joined([item.location, item.workMode, when], " | ");
        if (rest) second.push(detail(`${item.subheading ? " - " : ""}${rest}`));
        return [[role(), []], [second, []]];
      }
      case "C": {
        const where = item.location ? `${item.location}${item.workMode ? ` (${item.workMode})` : ""}` : item.workMode;
        // Beside a company or school, the place starts with the template's separator (base.css
        // .entry-place), so an ATS reads "WE AS WEB | Cluj-Napoca, Romania", never one name.
        const placed = where ? [item.subheading ? el("span", "entry-detail entry-place", where) : detail(where)] : [];
        return [[role(), dates()], [company(), placed]];
      }
      case "H": {
        // Role, then "dates | location" at the end of the same line; the company alone below.
        // The place after the dates starts with the separator (base.css .entry-place) and a real
        // space, so the text reads "Role 03/2024 – Present | London, United Kingdom Company".
        const where = item.location ? `${item.location}${item.workMode ? ` (${item.workMode})` : ""}` : item.workMode;
        const placed = where ? [el("span", when ? "entry-detail entry-place" : "entry-detail", where)] : [];
        return [[role(), [...dates(), ...(when && where ? [" "] : []), ...placed]], [company(), []]];
      }
      case "K": {
        // Templates 14 and 15 (2026-12-10): "Role ...... 03/2024 – Present", then "Company ...... London" (the place
        // at the end of the company line, no separator drawn; base.css keeps an invisible space so the
        // text reads "Company London, United Kingdom").
        const where = item.location ? `${item.location}${item.workMode ? ` (${item.workMode})` : ""}` : item.workMode;
        const placed = where ? [item.subheading ? el("span", "entry-detail entry-place", where) : detail(where)] : [];
        return [[role(), dates()], [company(), placed]];
      }
      case "I": {
        // Template 16 (as Enhancv): "Company ...... City" then "Role ...... dates", so the text reads
        // "Automaly London, United Kingdom Senior Engineer Mar 2024 - Present".
        const where = item.location ? `${item.location}${item.workMode ? ` (${item.workMode})` : ""}` : item.workMode;
        return [[company(), where ? [detail(where)] : []], [role(), dates()]];
      }
      case "J": {
        // Template 17 (as Enhancv): the role, the company, then the dates and the place, each after a
        // drawn icon (base.css 10f), so the text reads "Role Company Mar 2024 - Present London, UK".
        const where = item.location ? `${item.location}${item.workMode ? ` (${item.workMode})` : ""}` : item.workMode;
        const last = [...dates(), ...(when && where ? [" "] : []), ...(where ? [el("span", "entry-detail entry-where", where)] : [])];
        return [[role(), []], [company(), []], [last, []]];
      }
      case "D":
        return [[company(), place ? [detail(place)] : []], [role(), dates()]];
      case "E": {
        const first = [...company()];
        if (place) first.push(detail(`${item.subheading ? " – " : ""}${place}`));
        return [[first, []], [role(), []], [dates(), []]];
      }
      case "F": {
        const where = joined([item.subheading, item.location, item.workMode], " · ");
        return [[[...role(), ...dates(" (", ")")], []], [where ? [detail(where)] : [], []]];
      }
      default: {
        const where = joined([item.subheading, item.location, item.workMode], " · ");
        return [[role(), []], [where ? [detail(where)] : [], []], [dates(), []]];
      }
    }
  }

  function renderEntryHeader(item, settings) {
    const header = el("div", "item-header");
    if (!item.heading && !item.subheading && !item.location && !item.dateRange) return null;
    const lines = entryLines(item, settings).filter(([main, aside]) => main.length || aside.length);
    lines.forEach(([main, aside], lineIndex) => {
      const line = el("div", "entry-line");
      const start = el("span", "entry-main");
      start.append(...main);
      // An invisible "," after each line's main part but the last, so text readers that join an
      // entry's lines keep role and company apart ("Senior Engineer, Eviden", 2026-12-10).
      if (main.length && lineIndex < lines.length - 1) start.append(atsSeparator(","));
      line.append(start);
      if (aside.length) {
        // A real space keeps the two parts apart in the extracted text.
        const end = el("span", "entry-aside");
        end.append(" ", ...aside);
        line.append(end);
      }
      header.append(line);
    });
    return header;
  }

  // Every template prints a project the same way: its name, a "Technologies:" line and
  // bullets, with no dates or company line.
  function renderProject(item) {
    const node = el("div", "item");
    if (item.heading) {
      const header = el("div", "item-header");
      header.append(el("h3", "item-heading", item.heading));
      if (item.focus.length) {
        const technologies = el("p", "item-technologies");
        technologies.append(el("span", "item-technologies-label", "Technologies:"), ` ${item.focus.join(", ")}`);
        header.append(technologies);
      }
      node.append(header);
    }
    if (item.description) node.append(rich(el("p", "item-description"), item.description));
    if (item.bullets.length) {
      const bullets = el("ul", "item-bullets");
      item.bullets.forEach((bullet) => bullets.append(rich(el("li"), bullet)));
      node.append(bullets);
    }
    return node;
  }

  function renderItem(item, settings, sectionKey = "") {
    if (sectionKey === "projects") return renderProject(item);
    // Education entries print without bullets in every template.
    if (sectionKey === "education") item = { ...item, bullets: [] };
    const node = el("div", "item");
    // Education in the one-line layout A (Templates 2 and 6) takes two lines instead (2026-12-10):
    // "Degree ...... dates", then "University ...... City", so a long school name never pushes the
    // dates onto a line of their own.
    const twoLineEducation = sectionKey === "education" && settings.entryLayout === "A";
    if (twoLineEducation) node.dataset.entryLayout = "C";
    if (settings.entryLayout) {
      const header = renderEntryHeader(item, twoLineEducation ? { ...settings, entryLayout: "C" } : settings);
      if (header) node.append(header);
    } else if (item.heading || item.dateRange) {
      const header = el("div", "item-header");
      const when = entryDates(item, settings);
      if (item.heading) header.append(el("h3", "item-heading", item.heading));
      if (item.heading && when) header.append(" ");
      if (when) {
        const date = settings.datePosition === "parentheses" && item.heading ? `(${when})` : when;
        header.append(el("p", "item-date", date));
      }
      node.append(header);
    }
    if (item.subheading && !settings.entryLayout) node.append(el("p", "item-subheading", item.subheading));
    if (item.link) {
      const value = el("bdi");
      value.append(anchor(item.link, displayUrl(item.link)));
      const link = el("p", "item-link");
      link.append(value);
      node.append(link);
    }
    if (item.description) node.append(rich(el("p", "item-description"), item.description));
    if (item.bullets.length) {
      const bullets = el("ul", "item-bullets");
      item.bullets.forEach((bullet) => bullets.append(rich(el("li"), bullet)));
      node.append(bullets);
    }
    // A job prints no line of its key skills: wherever it stands, an ATS takes
    // it for the company name. They are in the Skills section.
    return node;
  }

  const DETAIL_TEXT = {
    colon: (detail) => `: ${detail}`,
    dash: (detail) => ` – ${detail}`,
    bracket: (detail) => ` (${detail})`,
  };

  // Punctuation is real text chosen per layout: rows and compact read as
  // sentences ("Tools: A, B"), grid and bubbles show each skill on its own,
  // columns puts the title on its own line over "A, B, C".
  function renderSkills(section, settings, labels) {
    const layout = settings.skillsLayout;
    const inline = layout === "rows" || layout === "compact" || layout === "columns" || layout === "dash" || layout === "stack";
    const skills = el("div", "skills");
    skills.dataset.groups = String(section.items.length);

    section.items.forEach((item, groupIndex) => {
      const group = el("div", "skill-group");
      if (item.heading) {
        // "dash" (Template 16) shows "Category:" since 2026-12-10, no drawn dash.
        const bare = layout === "grid" || layout === "columns" || layout === "stack";
        const title = el("h3", "skill-group-title", bare ? item.heading : `${item.heading}:`);
        // A bare title still ends with an invisible ":", so text readers do not run it into its
        // first skill ("Cloud Platforms AWS", 2026-12-10).
        if (bare) title.append(atsSeparator(":"));
        group.append(title, " ");
      }
      const skillList = el("ul", "skill-list");
      item.skills.forEach((skill, index) => {
        const entry = el("li", "skill");
        entry.append(rich(el("span", "skill-name"), skill.name));
        // Skills print as names only; years and levels are left out in every template.
        if (inline && index < item.skills.length - 1) entry.append(labels.listSeparator);
        // One group per line ("rows", "dash"): an invisible ";" ends the group, so text readers that
        // join lines do not run its last skill into the next title ("…Linux MSP Platforms:", 2026-12-10).
        if ((layout === "rows" || layout === "dash") && index === item.skills.length - 1 && groupIndex < section.items.length - 1) {
          entry.append(atsSeparator(";"));
        }
        skillList.append(entry);
        // A real space between tags and inline items keeps extracted words apart.
        if (layout !== "grid" && index < item.skills.length - 1) skillList.append(" ");
      });
      group.append(skillList);
      if (layout === "compact" && groupIndex < section.items.length - 1) group.append(el("span", "skill-group-sep", " · "));
      skills.append(group);
      if (layout === "compact") skills.append(" ");
    });
    // columns: groups 1, 3, 5... in the left column and 2, 4, 6... in the right (as FlowCV places
    // them), so the text reads every group of the left column before the right one.
    if (layout === "columns" && section.items.length > 1) {
      const groups = [...skills.children];
      const left = el("div", "skill-column");
      const right = el("div", "skill-column");
      left.append(...groups.filter((_, index) => index % 2 === 0));
      right.append(...groups.filter((_, index) => index % 2 === 1));
      skills.replaceChildren(left, right);
    }
    return skills;
  }

  function orderBlocks(resume, theme) {
    const blocks = [];
    if (resume.summary) blocks.push({ key: "summary" });
    resume.sections.forEach((section) => blocks.push({ key: section.key, section }));

    const order = list(theme.sectionOrder).map((key) => text(key).toLowerCase()).filter(Boolean);
    const hidden = new Set(list(theme.hiddenSections).map((key) => text(key).toLowerCase()));
    const rank = (block) => (order.includes(block.key) ? order.indexOf(block.key) : order.length);
    return blocks
      .filter((block) => !hidden.has(block.key))
      .map((block, index) => ({ block, index }))
      .sort((a, b) => rank(a.block) - rank(b.block) || a.index - b.index)
      .map(({ block }) => block);
  }

  function renderResumeDocument(data, settings, labels) {
    const { candidate, resume, theme } = data;
    const article = createDocument("resume", settings);
    const header = renderHeader(candidate, resume, settings, labels);
    // summaryInHeader: the summary sits in the header before the contact line (no title, as the
    // design it copies), so the text reads name, headline, summary, contact.
    const headerSummary = summaryInHeader && resume.summary
      && !list(theme.hiddenSections).map((key) => text(key).toLowerCase()).includes("summary");
    if (headerSummary) header.insertBefore(rich(el("p", "summary header-summary"), resume.summary), header.querySelector("address"));
    article.append(header);

    const body = el("div", "doc-body resume-body");
    // Two columns (template columns, Template 17): the side sections in the narrow right column, the
    // rest in the wide left one. Chrome takes each column on to the next page by itself, and the PDF's
    // text reads the left column, then the right one, page by page.
    const main = columnSide ? el("div", "resume-col resume-col--main") : body;
    const side = columnSide ? el("div", "resume-col resume-col--side") : body;
    if (columnSide) body.append(main, side);
    orderBlocks(resume, theme).forEach(({ key, section }, index) => {
      const column = columnSide && columnSide.has(key) ? side : main;
      if (!section) {
        if (headerSummary) return;
        const summary = renderSection(labels.summary, "section-summary", "section--summary");
        summary.append(rich(el("p", "summary"), resume.summary));
        column.append(summary);
        return;
      }
      const isSkills = section.type === "skills";
      const node = renderSection(section.title, `section-${index}`, isSkills ? "section--skills" : "");
      node.dataset.section = key;
      if (isSkills) node.append(renderSkills(section, settings, labels));
      else section.items.forEach((item) => node.append(renderItem(item, settings, key)));
      column.append(node);
    });
    article.append(body);
    return article;
  }


  /* ---------- Cover letter ---------- */

  function today(language) {
    try {
      return new Intl.DateTimeFormat(language || "en", { dateStyle: "long" }).format(new Date());
    } catch {
      return new Date().toDateString();
    }
  }

  /* Letter layouts (templates.js letterLayout, 2026-12-10), each in DOM = reading order, no floats or
     positioned boxes (Chrome writes those out of order in the PDF):
       block     header, date, recipient, subject, letter
       modified  block with the date and sign-off from the centre line
       footer    name as a letterhead; the contact line at the foot of the page
       side      name, contact and recipient in a side panel; the letter beside it
       formal    sender block on the right; recipient left and date right; a handwritten signature
       banner    the subject in a band, then recipient left and date right
       grid      labels (Date, To, Re) in a left column, values and the letter in the right one */
  const LETTER_LAYOUTS = new Set(["block", "modified", "footer", "side", "formal", "banner", "grid"]);

  // Letters filled the header's role line and the subject with the same job title; the header drops it.
  function sameText(a, b) {
    const plain = (value) => text(value).toLowerCase().replace(/\s+/g, " ").trim();
    return Boolean(plain(b)) && plain(a).includes(plain(b));
  }

  function renderLetterDocument(data, settings, labels) {
    const { candidate, resume, coverLetter: letter, theme } = data;
    const layout = LETTER_LAYOUTS.has(settings.letterLayout) ? settings.letterLayout : "block";
    const article = createDocument("letter", settings);
    const header = renderHeader(candidate, resume, settings, labels);
    article.append(header);

    const subjectText = letter.subject || [labels.subject, resume.targetRole].filter(Boolean).join(" ");
    const headline = header.querySelector(".candidate-headline");
    if (headline && subjectText && sameText(subjectText, headline.textContent)) headline.remove();

    const date = el("p", "letter-date", letter.date || today(text(theme.language)));
    const recipient = letter.recipient;
    const lines = [recipient.name, recipient.title, recipient.company || resume.targetCompany, ...recipient.address].filter(Boolean);
    let recipientBlock = null;
    if (lines.length) {
      recipientBlock = el("div", "letter-recipient");
      lines.forEach((line) => recipientBlock.append(el("p", "", line)));
    }
    const subject = subjectText ? el("h2", "letter-subject", subjectText) : null;
    const greeting = el("p", "letter-greeting", letter.greeting || (recipient.name ? `${labels.dear} ${recipient.name},` : labels.greeting));
    const paragraphs = letter.paragraphs.map((paragraph) => rich(el("p", "letter-paragraph"), paragraph));

    const signature = letter.signature || candidate.fullName;
    const signOff = el("div", "letter-signoff");
    signOff.append(el("p", "letter-closing", letter.closing || labels.closing));
    // The handwritten name is drawn in a script font; the typed name under it is the one that counts.
    if (layout === "formal") signOff.append(el("p", "letter-handwriting", signature));
    signOff.append(el("p", "letter-signature", signature));

    const body = el("div", "doc-body letter-body");
    // Recipient on the left, date on the right of the same row.
    const metaRow = () => {
      const row = el("div", "letter-meta");
      if (recipientBlock) row.append(recipientBlock);
      row.append(date);
      return row;
    };
    if (layout === "side") {
      // The side panel is the header: name, contact, then the recipient.
      if (recipientBlock) header.append(recipientBlock);
      body.append(date, ...[subject].filter(Boolean), greeting, ...paragraphs, signOff);
    } else if (layout === "formal") {
      body.append(metaRow(), ...[subject].filter(Boolean), greeting, ...paragraphs, signOff);
    } else if (layout === "banner") {
      body.append(...[subject].filter(Boolean), metaRow(), greeting, ...paragraphs, signOff);
    } else if (layout === "grid") {
      const row = (label, ...values) => {
        body.append(el("p", "letter-label", label));
        const cell = el("div", "letter-value");
        cell.append(...values);
        body.append(cell);
      };
      row(labels.letterDate, date);
      if (recipientBlock) row(labels.letterTo, recipientBlock);
      if (subject) row(labels.letterSubject, subject);
      const letterCell = el("div", "letter-value letter-text");
      letterCell.append(greeting, ...paragraphs, signOff);
      body.append(letterCell);
    } else {
      body.append(date, ...[recipientBlock, subject].filter(Boolean), greeting, ...paragraphs, signOff);
    }
    article.append(body);

    if (layout === "footer") {
      const contact = header.querySelector(".contact");
      if (contact) {
        const footer = el("footer", "letter-footer");
        footer.append(contact);
        article.append(footer);
      }
    }
    return article;
  }


  /* ---------- Page fitting ---------- */

  function estimatePages(article) {
    const probe = el("div");
    probe.style.cssText = "position:absolute;visibility:hidden;height:var(--page-area-height)";
    (directRenderMode ? mount : document.body).append(probe);
    const pageHeight = probe.getBoundingClientRect().height;
    probe.remove();

    const style = getComputedStyle(article);
    const top = article.getBoundingClientRect().top + parseFloat(style.paddingTop);
    const body = article.querySelector(".doc-body") || article;
    const contentHeight = body.getBoundingClientRect().bottom - top;
    return pageHeight > 0 ? Math.max(1, Math.ceil((contentHeight - 1) / pageHeight)) : 1;
  }

  // The pages the document prints on, from the page view's columns (see "Filling
  // pages"), which also count the space a block leaves when it moves on whole.
  // estimatePages adds up the content alone and can be a page short.
  function printedPages(article) {
    return inPageFlow(article, () => Math.max(1, article.getClientRects().length));
  }

  /* ---------- Headline ----------
     A long headline ("Senior Engineer | Platform | MLOps | AWS | …") wrapped to two or three
     lines under the name and looked messy. It steps down by 0.25pt until it fits one line, not
     below HEADLINE_MIN_PT; if even that is not enough it keeps its normal size (two small lines
     read worse than two normal ones). The text is never changed. */
  const HEADLINE_MIN_PT = 9.5;

  function headlineLines(node) {
    // Exact text (exactText) sets its own lines: count those.
    const exactRows = node.querySelectorAll(":scope > .xl").length;
    if (exactRows) return exactRows;
    const range = document.createRange();
    range.selectNodeContents(node);
    return new Set([...range.getClientRects()].filter((box) => box.width > 0).map((box) => Math.round(box.top))).size;
  }

  function fitHeadline(article) {
    const headline = article.querySelector(".resume-header .candidate-headline");
    if (!headline) return;
    headline.style.removeProperty("font-size");
    exactText(headline);
    if (headlineLines(headline) <= 1) return;
    const startPoints = (parseFloat(getComputedStyle(headline).fontSize) * 72) / 96;
    for (let quarter = Math.ceil(startPoints * 4) - 1; quarter >= HEADLINE_MIN_PT * 4; quarter -= 1) {
      headline.style.fontSize = `${quarter / 4}pt`;
      exactText(headline);
      if (headlineLines(headline) <= 1) return;
    }
    headline.style.removeProperty("font-size");
    exactText(headline);
  }

  /* ---------- Contact line ----------
     Email, phone, location and links print on one line, inside the page
     area, with their text unchanged. When the line is too wide:
       1. the space around the separators tightens from 6pt to CONTACT_TIGHT_GAP;
       2. the text steps down by 0.25pt to CONTACT_FLOOR_PT;
       3. then, as a last resort, the items wrap onto a second line at the
          normal size (with a warning), each item kept whole.
     (A stacked contact list, letter layouts "side" and "formal", is one item
     a line, its address wrapping at spaces; only a longer email or URL makes
     it step down.) It never runs into the page margin: Chrome's
     print drops glyphs that reach far into it, which cut letters off emails
     and LinkedIn URLs (and so broke them for ATS parsers). */
  const CONTACT_TIGHT_GAP = "3pt";
  const CONTACT_FLOOR_PT = 8;

  function contactOverflows(list) {
    const items = [...list.children];
    if (!items.length) return false;
    let start = Infinity;
    let end = -Infinity;
    for (const item of items) {
      const box = item.getBoundingClientRect();
      start = Math.min(start, box.left);
      end = Math.max(end, box.right);
    }
    // Half a pixel absorbs rounding; the items themselves never break (base.css).
    return end - start > list.getBoundingClientRect().width + 0.5;
  }

  function fitContactLine(article, warnings) {
    // In the header, or at the foot of a letter (letterLayout "footer").
    const contact = article.querySelector(":is(.resume-header, .letter-footer) .contact");
    const list = contact?.querySelector(".contact-list");
    if (!list) return;
    contact.style.removeProperty("--contact-size");
    contact.style.removeProperty("--contact-gap");
    delete contact.dataset.wrap;
    exactText(contact);
    if (!contactOverflows(list)) return;

    // 1. Tighter separators, same size.
    contact.style.setProperty("--contact-gap", CONTACT_TIGHT_GAP);
    exactText(contact);
    if (!contactOverflows(list)) return;

    const fitsAt = (points) => {
      contact.style.setProperty("--contact-size", `${points}pt`);
      exactText(contact);
      return !contactOverflows(list);
    };
    // 2. Quarter points, counted as whole numbers so the steps do not drift.
    const startPoints = (parseFloat(getComputedStyle(contact).fontSize) * 72) / 96;
    for (let quarter = Math.ceil(startPoints * 4) - 1; quarter >= CONTACT_FLOOR_PT * 4; quarter -= 1) {
      if (fitsAt(quarter / 4)) return;
    }

    // 3. Still too long at the floor (a full street address in a letter): back to the normal size,
    // and the items wrap onto more lines, each item whole (a long address may break at its spaces).
    // Below the floor the text was hard to read, and ATS readers split it ("name@ gmail.com", 2026-12-10).
    contact.style.removeProperty("--contact-size");
    contact.dataset.wrap = "";
    exactText(contact);
    warnings.push("The contact line is very long: it continues on a second line.");
  }

  /* ---------- Exact text (templates with `exactText`, js/templates.js) ----------
     Chrome on Windows prints letters at whole-pixel widths; Chrome on Linux (the server, and the
     FlowCV originals Templates 14 and 15 copy) at their exact widths, so the same text breaks into
     different lines. These templates lay out their own text instead: line breaks and every letter's
     position come from the font's exact widths and kerning (metrics/<name>.js, written by
     scripts/build-font-metrics.cjs), the way Chrome on Linux sets them, including its font size in
     whole 1/64 px. Each letter becomes an inline box of its exact width, so Chrome on any computer
     only draws it. The letters, spaces included, stay real text in reading order: the PDF text and
     its words read as before. A block with a character the metrics lack keeps Chrome's layout.
     A PDF draws each box with its own command, which made these PDFs over 95 KB; so neighbouring
     letters of a word share one box (a piece) while their own positions on this computer stay within
     the template's tolerance (js/templates.js exactTolerance, else EXACT_PIECE_TOLERANCE) of the exact
     ones (exactFragment). On Linux, where Chrome's positions are the exact ones, a piece is a whole
     word. Line breaks never change (they come from the exact widths); a letter only lands a little
     nearer or further inside its word. Box edges sit on a 1/EXACT_GRID px grid (within 1/8 px of
     exact): the PDF writes each box's place in full, and 1/64 px places made it about 7 KB bigger.
     2026-12-10, measured against letter-exact prints of the longest real résumé (2 pages after
     fitting; glyph positions read from the PDFs): word gaps within 0.32pt, 0.08pt on average, at 0.25px
     (Templates 8-10, 71-77 KB); Template 11 (slate, two dense columns) needs 0.35px for 90.5 KB.
     Before: 0.15px pieces across words, 104-110 KB in Template 11. */
  const EXACT_PIECE_TOLERANCE = 0.25;
  const EXACT_GRID = 4;
  const loadedMetrics = new Set();
  const exactOriginals = new WeakMap();
  let exactTemplate = false;
  // This template's tolerance (js/templates.js exactTolerance), else EXACT_PIECE_TOLERANCE.
  let exactTolerance = EXACT_PIECE_TOLERANCE;
  // The contact fields in the template's own order (js/templates.js contactOrder), else the default.
  let contactOrder = null;
  // The summary inside the header, between the headline and the contact line (js/templates.js
  // summaryInHeader, Template 3 since 2026-12-10), instead of its own section.
  let summaryInHeader = false;
  // Breaks after a hyphen inside a word too, as Chrome makes them (template hyphenBreaks: Template 16,
  // as Enhancv: "cross-" / "functional"). Other templates keep hyphenated words whole for ATS.
  let exactHyphenBreaks = false;
  // QTS px per design px of the copied original (template exactUnit, pt per px; 1 = CSS px).
  let exactDesignPx = 1;
  // The section keys of a two-column template's right column (template columns.side), else null.
  let columnSide = null;
  // Template repeatTitles: section titles shown again where a section goes on over a page break.
  let repeatTitles = false;
  // With exactHyphenBreaks, hyphenated words kept whole (.nobr) all the same, until the last fitting steps.
  let hyphenWordsWhole = true;

  function loadExactMetrics(name) {
    if (loadedMetrics.has(name)) return Promise.resolve();
    return new Promise((resolve) => {
      const script = document.createElement("script");
      script.src = directRenderMode ? `/resume-templates/metrics/${name}.js` : `metrics/${name}.js`;
      script.onload = () => {
        loadedMetrics.add(name);
        resolve();
      };
      // Without metrics the template keeps Chrome's own layout.
      script.onerror = () => resolve();
      document.head.append(script);
    });
  }

  function exactFace(style) {
    const family = style.fontFamily.split(",")[0].trim().replace(/^["']|["']$/g, "");
    const faces = (window.QTS_FONT_METRICS || {})[family];
    if (!faces) return null;
    const weight = parseInt(style.fontWeight, 10) >= 600 ? "700" : "400";
    return faces[`${weight} ${style.fontStyle === "normal" ? "normal" : "italic"}`] || null;
  }

  const isInlineDisplay = (display) => display === "inline" || display === "contents";

  // The block's text as letters with their exact advance (px) and their inline elements (path);
  // null when it holds a nested block or a character or font the metrics lack.
  function exactLetters(block) {
    const runs = [];
    const walk = (node, path) => {
      for (const child of node.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
          if (child.data) runs.push({ text: child.data, style: getComputedStyle(child.parentElement), path });
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          const style = getComputedStyle(child);
          if (style.display === "none") continue;
          if (!isInlineDisplay(style.display) || child.matches("svg, img, br")) return false;
          if (walk(child, [...path, child]) === false) return false;
        }
      }
      return true;
    };
    if (!walk(block, [])) return null;
    const preLine = getComputedStyle(block).whiteSpace === "pre-line";
    const letters = [];
    let afterSpace = true;
    for (let index = 0; index < runs.length; index += 1) {
      const { text, style, path } = runs[index];
      const face = exactFace(style);
      if (!face) return null;
      // (+0.01: 8.24601pt / 0.634308 is 12.99999px, i.e. 13px, not 831.9994/64)
      const sizePx = Math.floor((parseFloat(style.fontSize) / exactDesignPx) * 64 + 0.01) / 64 * exactDesignPx;
      const scale = sizePx / face.upm;
      const spacing = style.letterSpacing === "normal" ? 0 : parseFloat(style.letterSpacing) || 0;
      const transform = style.textTransform;
      const shown = transform === "uppercase" ? text.toUpperCase() : transform === "lowercase" ? text.toLowerCase() : text;
      for (const raw of shown) {
        if (raw === "\n" && preLine) {
          while (letters.length && letters.at(-1).ch === " ") letters.pop();
          letters.push({ br: true });
          afterSpace = true;
          continue;
        }
        let ch = raw;
        if (/\s/.test(ch)) {
          if (afterSpace) continue;
          ch = " ";
          afterSpace = true;
        } else {
          afterSpace = false;
        }
        const advance = face.adv[ch];
        if (advance === undefined) return null;
        letters.push({ ch, run: index, face, scale, path, width: advance * scale + spacing });
      }
    }
    while (letters.length && (letters.at(-1).ch === " " || letters.at(-1).br)) letters.pop();
    // Kerning between neighbours in the same font and size, across inline elements too: Chrome
    // shapes text that way ("Amazon Route 53" + "," in a skill list kern like one text).
    for (let i = 0; i + 1 < letters.length; i += 1) {
      const a = letters[i];
      const b = letters[i + 1];
      if (a.br || b.br || a.face !== b.face || a.scale !== b.scale) continue;
      const kern = a.face.kern[a.ch + b.ch];
      if (kern) a.width += kern * a.scale;
    }
    letters.runs = runs;
    return letters;
  }

  // Greedy breaks at spaces, as Chrome makes them; spaces at a line's end do not count.
  function exactLines(letters, width) {
    const lines = [[]];
    let used = 0;
    let spaces = 0;
    for (let i = 0; i < letters.length;) {
      const letter = letters[i];
      const line = lines.at(-1);
      if (letter.br) {
        lines.push([]);
        used = spaces = 0;
        i += 1;
        continue;
      }
      if (letter.ch === " ") {
        if (line.length) {
          line.push(letter);
          spaces += letter.width;
        }
        i += 1;
        continue;
      }
      let end = i;
      let word = 0;
      while (end < letters.length && !letters[end].br && letters[end].ch !== " ") {
        word += letters[end++].width;
        // "cross-functional": a break may follow the hyphen between two letters, though never inside
        // a no-break span (.nobr, keepHyphenatedWords): readers drop a hyphen at a line end.
        if (exactHyphenBreaks && letters[end - 1].ch === "-" && end - 1 > i && /\p{L}/u.test(letters[end - 2].ch)
          && end < letters.length && /\p{L}/u.test(letters[end].ch || "")
          && !(hyphenWordsWhole && letters[end - 1].path.some((node) => node.classList?.contains("nobr")))) break;
      }
      if (line.some((item) => item.ch !== " ") && used + spaces + word > width + 1 / 128) {
        while (line.length && line.at(-1).ch === " ") line.pop();
        lines.push(letters.slice(i, end));
        used = word;
      } else {
        line.push(...letters.slice(i, end));
        used += spaces + word;
      }
      spaces = 0;
      i = end;
    }
    return lines;
  }

  // The letters as boxes inside shallow copies of their inline elements (strong, a, span…). Each
  // width is the step between the letter's exact start and end along the line, on a grid of
  // 1/EXACT_GRID px, so the positions never drift along the line.
  function exactFragment(letters) {
    const fragment = document.createDocumentFragment();
    const open = [];
    let x = 0;
    for (const letter of letters) {
      letter.x = x;
      const start = Math.round(x * EXACT_GRID);
      x += letter.width;
      letter.box = (Math.round(x * EXACT_GRID) - start) / EXACT_GRID;
    }
    // Pieces: neighbours from the same text share one box, which starts at its first letter's exact
    // place, while their own positions on this computer (letter.nat, exactNatural) stay within
    // exactTolerance of their exact ones. Every word starts a box of its own, so the gaps between
    // words keep their exact widths: the eye notices an uneven word gap first ("licensing,group").
    const pieces = [];
    for (const letter of letters) {
      const piece = pieces.at(-1);
      if (piece && piece.run === letter.run && letter.nat !== undefined && piece.nat !== undefined
        && !(letter.ch !== " " && piece.text.endsWith(" "))
        && Math.abs(letter.nat - piece.nat - (letter.x - piece.x)) <= exactTolerance) {
        piece.text += letter.ch;
        piece.box += letter.box;
      } else {
        pieces.push({ run: letter.run, path: letter.path, nat: letter.nat, x: letter.x, text: letter.ch, box: letter.box });
      }
    }
    for (const piece of pieces) {
      let depth = 0;
      while (depth < open.length && depth < piece.path.length && open[depth].source === piece.path[depth]) depth += 1;
      open.length = depth;
      for (let level = depth; level < piece.path.length; level += 1) {
        const copy = piece.path[level].cloneNode(false);
        (open.at(-1)?.copy || fragment).append(copy);
        open.push({ source: piece.path[level], copy });
      }
      const box = document.createElement("span");
      box.className = "xg";
      // Read as one text per line (exactLine) instead of one tagged item per piece in the PDF.
      box.setAttribute("aria-hidden", "true");
      box.style.width = `${piece.box}px`;
      box.textContent = piece.text;
      (open.at(-1)?.copy || fragment).append(box);
    }
    return fragment;
  }

  // Each letter's own offset from the start of its text (letter.nat): where Chrome on this computer puts
  // it with the same font, read from a hidden copy of the block's texts. On Windows Chrome's letters are
  // whole pixels wide, so its positions drift from the exact ones; on Linux they are the exact ones.
  function exactNatural(letters) {
    const runs = new Map();
    letters.forEach((letter) => {
      if (letter.br) return;
      if (!runs.has(letter.run)) runs.set(letter.run, []);
      runs.get(letter.run).push(letter);
    });
    const probe = document.createElement("div");
    probe.setAttribute("aria-hidden", "true");
    probe.style.cssText = "position:absolute;left:0;top:0;visibility:hidden;white-space:pre;";
    const texts = [];
    for (const [index, list] of runs) {
      const style = letters.runs[index].style;
      const span = document.createElement("span");
      for (const name of ["font-family", "font-size", "font-weight", "font-style", "font-stretch", "font-kerning", "font-variant-ligatures", "font-variant-numeric", "font-variant-caps", "font-feature-settings", "font-variation-settings"]) {
        span.style.setProperty(name, style.getPropertyValue(name));
      }
      span.style.setProperty("letter-spacing", "0");
      span.style.setProperty("word-spacing", "0");
      const node = document.createTextNode(list.map((letter) => letter.ch).join(""));
      span.append(node);
      probe.append(span, document.createElement("br"));
      texts.push([node, list]);
    }
    (directRenderMode ? mount : document.body).append(probe);
    const range = document.createRange();
    for (const [node, list] of texts) {
      let offset = 0;
      let origin = null;
      for (const letter of list) {
        range.setStart(node, offset);
        range.setEnd(node, offset + letter.ch.length);
        const rect = range.getClientRects()[0];
        if (rect) {
          if (origin === null) origin = rect.left;
          letter.nat = rect.left - origin;
        }
        offset += letter.ch.length;
      }
    }
    probe.remove();
  }

  // One line of letters, named by its text for screen readers and the PDF's tags: Chrome tags every
  // letter box otherwise, which made a two-page résumé over 1 MB.
  function exactLine(letters, className) {
    const line = document.createElement("span");
    line.className = className;
    line.setAttribute("role", "paragraph");
    line.setAttribute("aria-label", letters.map((letter) => letter.ch).join(""));
    line.append(exactFragment(letters));
    return line;
  }

  function exactRestore(root) {
    const done = [...(root.matches?.("[data-exact]") ? [root] : []), ...root.querySelectorAll("[data-exact]")];
    for (const block of done) {
      if (!block.isConnected || !exactOriginals.has(block)) continue;
      block.replaceChildren(...exactOriginals.get(block));
      delete block.dataset.exact;
    }
  }

  // Lays out every text block in `root` (or `root` itself) exactly; run again after any size change.
  function exactText(root) {
    if (!exactTemplate || !root) return;
    exactRestore(root);
    const blocks = new Set();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.data.trim()) continue;
      let block = node.parentElement;
      while (block && block !== root && isInlineDisplay(getComputedStyle(block).display)) block = block.parentElement;
      if (block) blocks.add(block);
    }
    for (const block of blocks) {
      const letters = exactLetters(block);
      if (!letters || !letters.length) continue;
      exactNatural(letters);
      const style = getComputedStyle(block);
      const parentDisplay = block.parentElement ? getComputedStyle(block.parentElement).display : "";
      // A flex item or a no-wrap block stays one line, as its width follows its text.
      const oneLine = /nowrap|pre/.test(style.whiteSpace) && style.whiteSpace !== "pre-line"
        || (/flex|grid/.test(parentDisplay) && !(parseFloat(style.flexGrow) > 0));
      exactOriginals.set(block, [...block.childNodes]);
      block.dataset.exact = "";
      if (oneLine) {
        block.replaceChildren(exactLine(letters, "xi"));
        continue;
      }
      const box = block.getBoundingClientRect();
      const width = box.width - ["paddingLeft", "paddingRight", "borderLeftWidth", "borderRightWidth"]
        .reduce((sum, key) => sum + (parseFloat(style[key]) || 0), 0);
      const rows = exactLines(letters, width).map((line) => exactLine(line, "xl"));
      // A bullet's own "•" first in its text, for a template that draws it (base.css .xb).
      if (block.matches(".item-bullets > li") && rows.length) {
        const mark = document.createElement("span");
        mark.className = "xb";
        mark.textContent = "•";
        rows[0].prepend(mark);
      }
      block.replaceChildren(...rows);
    }
  }

  /* density "auto" (default), résumé: aim for two pages unless a target was selected.
       1. Measure at normal size: N pages.
       2. If N exceeds the target, tighten one step at a time and stop as soon as it fits
          (option A, 2026-12-10; shrinkToFit):
            a. body text and bullets no larger than 10.5pt;
            b. 6pt section gaps, keeping 1pt bullet gaps;
            c. line height 1.15;
            d. body text, bullets and dates 10pt;
            e. side margins 8mm.
          The text steps never go under the Manager's higher fitting minimum.
       3. If it still does not fit, retain those reductions and print all pages.
          No further shrinking, rewriting, or content removal.
       Resumes already within two pages keep their normal sizes with the auto target.
     A cover letter only tightens its spacing when it runs past its one page. */
  function fitToPages(article, density, warnings) {
    // The app's own preview (direct render) has no page view to measure with.
    const measurePages = directRenderMode ? estimatePages : printedPages;
    const countPages = (node) => {
      exactText(node);
      // Repeated titles take room, so every fitting step counts its pages with them.
      if (!directRenderMode && repeatTitles) repeatSectionTitles(node);
      return measurePages(node);
    };
    article.classList.toggle("doc--compact", density === "compact");
    if (density === "compact") keepManagerValues(article);
    let pages = countPages(article);
    if (density === "auto" && DOCUMENT === "resume" && pages > 1) {
      // A numeric Manager setting overrides the default two-page goal.
      const target = fitTarget === "auto" ? 2 : Number(fitTarget);
      if (pages > target) {
        pages = shrinkToFit(article, countPages, target);
        if (pages > target) {
          warnings.push(`The resume needs about ${pages} pages after fitting to the ${target}-page target. All content is kept on ${pages} pages with the reduced settings.`);
        }
      }
    } else if (density === "auto" && DOCUMENT === "cover-letter" && pages > COVER_LETTER_PAGE_LIMIT) {
      article.classList.add("doc--compact");
      keepManagerValues(article);
      pages = countPages(article);
    }
    if (DOCUMENT === "cover-letter" && pages > COVER_LETTER_PAGE_LIMIT) {
      warnings.push(`The cover letter needs about ${pages} pages and exceeds the ${COVER_LETTER_PAGE_LIMIT}-page limit.`);
    }
    return pages;
  }

  // Back to the template's normal sizes and spacing (and the Manager's own values); returns the
  // page count.
  function normalSize(article, countPages) {
    article.classList.remove("doc--compact");
    SHRINK_PROPERTIES.forEach((name) => article.style.removeProperty(name));
    setDenseMargins(false);
    return countPages(article);
  }

  const tokenNumber = (node, name) => parseFloat(getComputedStyle(node).getPropertyValue(name));

  // Compact density sets fixed spacing; a Manager's own smaller value stays.
  function keepManagerValues(article) {
    for (const name of COMPACT_TOKENS) {
      const own = layoutValues[name];
      if (own !== undefined && own < tokenNumber(article, name)) {
        article.style.setProperty(name, name === "--leading-body" ? String(own) : `${own}pt`);
      }
    }
  }

  // Sets each value only where it is lower than the current one: fitting never enlarges anything.
  function lowerTo(article, values) {
    for (const [name, value] of Object.entries(values)) {
      const current = tokenNumber(article, name);
      if (!(current <= parseFloat(value))) article.style.setProperty(name, value);
    }
  }

  // Narrower side margins (never wider than saved ones), preserving top and bottom:
  // the page tokens (what the page
  // view measures) and a matching @page rule (what Chrome prints), added after the runtime style
  // so it has the last word. Off: back to this render's margins.
  function setDenseMargins(on) {
    styleRoot.querySelector("#resume-dense-margins")?.remove();
    const margins = on
      ? { ...marginsMm, inline: Math.min(marginsMm.inline, FIT_SIDE_MARGIN_MM) }
      : marginsMm;
    for (const side of ["top", "inline", "bottom"]) {
      if (on || customMargins) root.style.setProperty(`--page-margin-${side}`, `${margins[side]}mm`);
      else root.style.removeProperty(`--page-margin-${side}`);
    }
    if (!on || directRenderMode) return; // the app preview has no printed pages
    const style = el("style");
    style.id = "resume-dense-margins";
    style.textContent = `@page { margin: ${margins.top}mm ${margins.inline}mm ${margins.bottom}mm; }`;
    styleRoot.append(style);
  }

  // The controlled shrink (option A, 2026-12-10), one step at a time, measuring after each and
  // stopping as soon as the document fits; returns the resulting page count, including extra pages
  // when all the steps together cannot reach `limit`. Text, section gaps, line height and margins
  // only decrease (a smaller saved value stays); automatic fitting keeps the extra gap between
  // bullets at 1pt for readability. Each step keeps the ones before it.
  function shrinkToFit(article, countPages, limit) {
    normalSize(article, countPages);
    const tokenPt = (name) => tokenNumber(article, name) || 0;
    const fits = () => {
      const pages = countPages(article);
      return pages <= limit ? pages : null;
    };
    // Text sizes are multiplied by --font-scale, so a printed size is divided by it. Never under
    // the Manager's higher fitting minimum, never larger than the text already is.
    const scale = tokenPt("--font-scale") || 1;
    const lowerText = (points, names) => {
      const size = `${Math.max(points, minTextPt) / scale}pt`;
      lowerTo(article, Object.fromEntries(names.map((name) => [name, size])));
      article.style.setProperty("font-size", `calc(${tokenPt("--text-body")}pt * var(--font-scale))`);
    };

    // a. Body text and bullets no larger than 10.5pt, with normal spacing and margins.
    lowerText(FIT_TEXT_PT, ["--text-body", "--text-bullet"]);
    let pages = fits();
    if (pages != null) return pages;

    // b. 6pt between sections, 1pt between bullets.
    article.style.setProperty("--space-section", `${Math.min(tokenPt("--space-section"), 6)}pt`);
    article.style.setProperty("--space-bullet", "1pt");
    pages = fits();
    if (pages != null) return pages;

    // c. Lines closer together: 1.15.
    article.style.setProperty("--leading-body", String(Math.min(tokenPt("--leading-body"), FIT_LEADING)));
    pages = fits();
    if (pages != null) return pages;

    // d. Body text, bullets and the dates and places beside them 10pt. Names, roles, titles and
    // the contact line keep their sizes.
    lowerText(MIN_TEXT_PT, ["--text-body", "--text-bullet", "--text-meta"]);
    pages = fits();
    if (pages != null) return pages;

    // e. Side margins 8mm: page tokens and print rule together.
    setDenseMargins(true);
    pages = fits();
    if (pages != null) return pages;

    // f. The few points of extra space kept for ATS readers (base.css --ats-space: under some
    // titles, above some contact lines and bullet lists) go too.
    article.style.setProperty("--ats-space", "0");
    pages = fits();
    if (pages != null) return pages;

    // g. A template that breaks after hyphens (exactHyphenBreaks) does so inside hyphenated words too.
    if (exactHyphenBreaks) {
      hyphenWordsWhole = false;
      pages = fits();
      if (pages != null) return pages;
    }
    if (!repeatTitles) return countPages(article);

    // h. Section titles are no longer repeated over page breaks (template repeatTitles). The last
    // step: every page is kept, even when the résumé is still over the target.
    repeatTitles = false;
    clearRepeatedTitles(article);
    return countPages(article);
  }

  /* ---------- Filling pages ----------
     A page ends early when the next block (a heading with its first entry, a
     bullet) does not fit, which would leave white space above the bottom
     margin. That space is shared out over the gaps between the sections,
     entries, skill groups and paragraphs on the page (not between bullets: an
     ATS that splits entries at wide gaps would cut an entry there), each growing by the same
     share of its size and at most tripling, so every page but the last ends at
     the bottom margin. Pages are found with the columns of the page view,
     which break exactly like print; a fill that would move anything to
     another page is retried smaller, then undone. */

  const FILL_GAPS = [
    ".section + .section",
    ".item + .item",
    ".skill-group + .skill-group",
    ".letter-paragraph + .letter-paragraph",
  ].join(", ");
  const FILL_MAX_GROWTH = 2;
  const FILL_SHARES = [1, 0.9, 0.75, 0.5, 0.25];
  const FILL_SPARE_PX = 1;

  // Runs measure() with the document flowed through the page columns, out of
  // sight, then puts it back.
  function inPageFlow(article, measure) {
    const home = article.parentNode;
    const next = article.nextSibling;
    const flow = el("div", "page-flow");
    flow.style.visibility = "hidden";
    flow.append(article);
    document.body.append(flow);
    try {
      return measure();
    } finally {
      home.insertBefore(article, next);
      flow.remove();
    }
  }

  // A section that goes on over a page break shows its title again above its first entry on the new
  // page (template repeatTitles: Templates 16 and 17, as Enhancv prints them). Real text, like the
  // original's. One title at a time, measured again after each, since a title can move the entries
  // after it. In two columns (Template 17) each column's sections, and a skills section by its groups.
  // A job whose bullets go on in a new column gets the title above its first bullet there (its list
  // split in two), so a reader does not file those bullets under the other column's last section.
  function clearRepeatedTitles(article) {
    article.querySelectorAll(".item-bullets--rest").forEach((rest) => {
      const head = rest.previousElementSibling?.previousElementSibling;
      if (head?.classList.contains("item-bullets")) head.append(...rest.childNodes);
      rest.remove();
    });
    article.querySelectorAll(".section-title--repeat").forEach((node) => node.remove());
  }

  function repeatSectionTitles(article) {
    clearRepeatedTitles(article);
    const parts = columnSide ? ":scope > .item, :scope > .skills > .skill-group" : ":scope > .item";
    for (let pass = 0; pass < 8; pass += 1) {
      const added = inPageFlow(article, () => {
        const layout = pageLayout(article);
        for (const section of article.querySelectorAll(".resume-body > .section, .resume-body > .resume-col > .section")) {
          const title = section.querySelector(":scope > .section-title");
          if (!title || !title.getClientRects().length) continue;
          let page = layout.columnOf(title.getClientRects()[0]);
          for (const item of section.querySelectorAll(parts)) {
            const rects = item.getClientRects();
            if (!rects.length) continue;
            const first = layout.columnOf(rects[0]);
            const copy = () => {
              const node = title.cloneNode(true);
              node.removeAttribute("id");
              node.classList.add("section-title--repeat");
              return node;
            };
            if (first > page && !item.previousElementSibling?.classList.contains("section-title")) {
              item.before(copy());
              return true;
            }
            page = layout.columnOf(rects[rects.length - 1]);
            if (page > first && columnSide) {
              const list = item.querySelector(":scope > .item-bullets:not(.item-bullets--rest)");
              const bullets = list ? [...list.children] : [];
              const turn = bullets.findIndex((li, index) => index > 0 && li.getClientRects().length && layout.columnOf(li.getClientRects()[0]) > first);
              if (turn > 0) {
                const rest = list.cloneNode(false);
                rest.classList.add("item-bullets--rest");
                rest.removeAttribute("id");
                rest.append(...bullets.slice(turn));
                list.after(copy(), rest);
                return true;
              }
            }
          }
        }
        return false;
      });
      if (!added) break;
    }
  }

  // An entry or skill group that starts a page has nothing above it there, so it drops the divider and
  // the space it draws between two of them (template pageTopDividers: false, Template 17: class
  // at-page-top, base.css 10f). Measured again until nothing changes: a page whose top moved up can take
  // more, which can change what starts the next page.
  function clearPageTopDividers(article) {
    article.querySelectorAll(".at-page-top").forEach((node) => node.classList.remove("at-page-top"));
    for (let pass = 0; pass < 8; pass += 1) {
      const changed = inPageFlow(article, () => {
        const layout = pageLayout(article);
        let found = false;
        for (const node of article.querySelectorAll(".item + .item, .skill-group + .skill-group")) {
          const rect = node.getClientRects()[0];
          if (!rect || node.classList.contains("at-page-top")) continue;
          const page = layout.columnOf(rect);
          if (page > 0 && rect.top - layout.columns[page].top < 1) {
            node.classList.add("at-page-top");
            found = true;
          }
        }
        return found;
      });
      if (!changed) break;
    }
  }

  function fillPages(article) {
    inPageFlow(article, () => {
      let layout = pageLayout(article);
      for (let page = 0; page < layout.columns.length - 1; page += 1) {
        const room = layout.columns[page].bottom - layout.bottoms[page] - FILL_SPARE_PX;
        const gaps = pageGaps(article, layout, page);
        const total = gaps.reduce((sum, gap) => sum + gap.size, 0);
        if (room <= 0 || total <= 0) continue;
        const extra = Math.min(room / total, FILL_MAX_GROWTH);
        for (const share of FILL_SHARES) {
          gaps.forEach((gap) => gap.node.style.setProperty(gap.property, `${gap.size * (1 + extra * share)}px`));
          const filled = pageLayout(article);
          if (filled.pages === layout.pages) {
            layout = filled;
            break;
          }
          gaps.forEach((gap) => gap.node.style.removeProperty(gap.property));
        }
      }
    });
  }

  // The document's pages (one column each), how far down each page's content
  // reaches, and which page every line of text is on, to compare by. (A box
  // without text, such as the empty start of a section whose title moved on,
  // may change page.)
  function pageLayout(article) {
    const columns = [...article.getClientRects()];
    const centre = (rect) => (rect.left + rect.right) / 2;
    const columnOf = (rect) =>
      columns.reduce((best, column, index) => (Math.abs(centre(column) - centre(rect)) < Math.abs(centre(columns[best]) - centre(rect)) ? index : best), 0);
    const bottoms = columns.map((column) => column.top);
    for (const node of article.querySelectorAll("*")) {
      const rects = node.getClientRects();
      if (!rects.length) continue;
      // Only a box's last piece shows where it ends; earlier pieces run to the end of their page.
      const last = rects[rects.length - 1];
      bottoms[columnOf(last)] = Math.max(bottoms[columnOf(last)], last.bottom);
    }
    const lines = [];
    const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    while (walker.nextNode()) {
      range.selectNodeContents(walker.currentNode);
      for (const rect of range.getClientRects()) {
        const index = columnOf(rect);
        lines.push(index);
        bottoms[index] = Math.max(bottoms[index], rect.bottom);
      }
    }
    return { columns, columnOf, bottoms, pages: lines.join() };
  }

  // The gaps that may grow on a page: the space above each matching element
  // that starts on the page below its top (at a page top that space is dropped).
  // Under a rule (divided entries, topline titles) the padding grows with it,
  // and between timeline entries the padding that carries the line.
  function pageGaps(article, layout, page) {
    const top = layout.columns[page].top;
    const space = (node, property) => ({ node, property, size: parseFloat(getComputedStyle(node).getPropertyValue(property)) || 0 });
    return [...article.querySelectorAll(FILL_GAPS)].flatMap((node) => {
      const first = node.getClientRects()[0];
      if (!first || layout.columnOf(first) !== page || first.top <= top + 1) return [];
      const gaps = [space(node, "margin-top")];
      if (parseFloat(getComputedStyle(node).borderTopWidth) > 0) gaps.push(space(node, "padding-top"));
      if (node.classList.contains("item")) gaps.push(space(node.previousElementSibling, "padding-bottom"));
      return gaps.filter((gap) => gap.size > 0);
    });
  }


  /* ---------- Render ---------- */

  async function renderResume(rawData, overrides = {}, context = null) {
    if (context?.mount && context?.root && context?.styleRoot) {
      directRenderMode = true;
      DOCUMENT = context.documentType === "cover-letter" ? "cover-letter" : "resume";
      root = context.root;
      mount = context.mount;
      styleRoot = context.styleRoot;
      scopeDirectStyle = context.scopeStyle;
    }
    const run = ++renderCount;
    root.dataset.renderState = "rendering";
    // Apply document-specific defaults before measuring text or fitting pages.
    root.dataset.document = DOCUMENT;
    currentData = rawData;

    const data = normalise(rawData);
    const { warnings } = data;
    const theme = { ...data.theme, ...overrides };
    const template = resolveTemplate(theme.template, warnings);
    const settings = resolveSettings(template, data.theme, overrides, warnings);
    if (theme.contentConsistency === "uniform") {
      settings.bulletStyle = "disc";
      if (settings.titleStyle === "topline") settings.titleStyle = "plain";
    }
    const labels = { ...DEFAULT_LABELS };
    for (const [key, value] of Object.entries(object(theme.labels))) {
      if (typeof value === "string") labels[key] = key === "listSeparator" ? value : value.trim();
    }

    applyDocumentSettings(theme, labels, template);
    setMetadata(data.candidate, data.resume);
    exactTemplate = false;
    const exactFiles = template.exactText ? [].concat(template.exactText) : [];
    exactDesignPx = template.exactUnit ? template.exactUnit / 0.75 : 1;
    exactTolerance = Number.isFinite(template.exactTolerance) && template.exactTolerance >= 0 && template.exactTolerance <= 2
      ? template.exactTolerance : EXACT_PIECE_TOLERANCE;
    contactOrder = Array.isArray(template.contactOrder) ? template.contactOrder : null;
    summaryInHeader = template.summaryInHeader === true;
    exactHyphenBreaks = template.hyphenBreaks === true;
    columnSide = Array.isArray(template.columns?.side) ? new Set(template.columns.side) : null;
    repeatTitles = template.repeatTitles === true;
    hyphenWordsWhole = true;
    await Promise.all([loadTemplate(template.id), ...exactFiles.map(loadExactMetrics)]);
    if (run !== renderCount) return null;

    let article =
      DOCUMENT === "resume" ? renderResumeDocument(data, settings, labels) : renderLetterDocument(data, settings, labels);
    article.dataset.template = template.id;
    if (exactFiles.length && exactFiles.every((name) => loadedMetrics.has(name))) article.dataset.exactText = "";
    if (theme.contentConsistency === "uniform") article.classList.add("doc--uniform-content");
    if (directRenderMode) {
      const currentArticle = mount.querySelector(".doc");
      if (currentArticle) {
        reconcileNode(currentArticle, article);
        article = currentArticle;
      } else {
        mount.replaceChildren(article);
      }
    } else {
      mount.replaceChildren(article);
    }

    // Web fonts only start loading once the text is laid out, so lay it out first; otherwise
    // fonts.ready resolves at once and the pages are measured with a fallback font.
    article.getBoundingClientRect();
    if (document.fonts) {
      // The page numbers (base.css section 2) are in a font the document may not use anywhere
      // else; unloaded, it would print nothing.
      document.fonts.load(PAGE_NUMBER_FONT).catch(() => {});
      await document.fonts.ready;
    }
    if (run !== renderCount) return null;

    exactTemplate = "exactText" in article.dataset;
    exactText(article);
    fitHeadline(article);
    fitContactLine(article, warnings);
    const pages = fitToPages(article, settings.density, warnings);
    if (!directRenderMode && repeatTitles) repeatSectionTitles(article);
    if (!directRenderMode && template.pageTopDividers === false) clearPageTopDividers(article);
    if (!directRenderMode && template.fill !== false) fillPages(article);
    root.dataset.document = DOCUMENT;
    root.dataset.template = template.id;
    root.dataset.pages = String(pages);
    if (warnings.length) root.dataset.warnings = warnings.join(" ");
    else delete root.dataset.warnings;
    warnings.forEach((warning) => console.warn(`[resume] ${warning}`));
    const layout = PAGES_VIEW && !directRenderMode ? showPages(article, (page, total) => pageNumberText(theme, labels, page, total)) : null;
    root.dataset.renderState = "ready";

    if (!directRenderMode) updateToolbar(template.id, pages, article.classList.contains("doc--compact"), warnings);
    return { document: DOCUMENT, template: template.id, settings, pages, warnings, layout };
  }


  /* ---------- Page view (?embed=1&view=pages) ----------
     The Resume page preview shows the document as its printed pages. The
     document flows through CSS columns exactly one page area tall; Chromium
     splits columns with the same fragmentation it splits printed pages with
     (break-inside, break-after, orphans and widows), so each column holds
     what the PDF prints on that page. Each sheet shows one column of its own
     copy, plus the page number @page prints in the margin. */

  function showPages(article, pageNumber) {
    const stack = el("div", "pages");
    // A picture of the pages: nothing in it takes focus, opens a link or is read out twice.
    stack.inert = true;
    const flows = [];
    const addSheet = (content) => {
      const sheet = el("div", "page");
      const flow = el("div", "page-flow");
      flow.append(content);
      sheet.append(flow);
      stack.append(sheet);
      flows.push(flow);
    };
    addSheet(article);
    const current = document.querySelector("body > .pages");
    if (current) current.replaceWith(stack);
    else document.body.append(stack);

    // A box split across columns has one client rect per column, in page order.
    const columns = [...article.getClientRects()];
    for (let index = 1; index < columns.length; index += 1) {
      addSheet(article.cloneNode(true));
      flows[index].style.transform = `translateX(${columns[0].left - columns[index].left}px)`;
    }
    flows.forEach((flow, index) => {
      const text = pageNumber(index + 1, flows.length);
      if (text) flow.parentElement.append(el("div", "page-number", text));
    });

    const first = flows[0].parentElement.getBoundingClientRect();
    const second = flows[1]?.parentElement.getBoundingClientRect();
    return {
      pageCount: flows.length,
      pageWidth: first.width,
      pageHeight: first.height,
      gap: second ? second.top - first.bottom : 0,
      height: stack.getBoundingClientRect().height,
    };
  }

  // What @page prints in the bottom-right margin (base.css section 2 and
  // applyDocumentSettings): nothing on page 1 or when page numbers are off.
  function pageNumberText(theme, labels, page, total) {
    if (page === 1 || theme.showPageNumbers !== true) return "";
    return `${labels.page} ${page} ${labels.of} ${total}`;
  }


  /* ---------- Data loading ---------- */

  function readStorage() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  }

  function writeStorage(data) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      // Storage can be unavailable (private mode); the render still works.
    }
  }

  async function loadInitialData() {
    if (window.RESUME_DATA && typeof window.RESUME_DATA === "object") return window.RESUME_DATA;

    const embedded = document.getElementById("resume-data");
    if (embedded && embedded.textContent.trim()) return JSON.parse(embedded.textContent);

    const source = params.get("data") || DEFAULT_DATA_URL;
    if (source === "local") {
      const saved = readStorage();
      if (saved) return saved;
      throw new Error("No JSON file has been loaded in this browser yet.");
    }

    const url = new URL(source, location.href);
    if (url.origin !== location.origin) throw new Error("The data file must be on the same site as this page.");
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Could not load ${source} (HTTP ${response.status}).`);
    return response.json();
  }

  function showLoadError(error) {
    root.dataset.renderState = "error";
    const box = el("div", "load-error no-print");
    box.append(el("p", "load-error-title", "No resume data loaded"), el("p", "", error.message));
    if (location.protocol === "file:") {
      box.append(
        el(
          "p",
          "",
          "Browsers block reading JSON files from a page opened from disk. Run “python -m http.server 8000” " +
            "in this folder and open http://localhost:8000/, or use “Load JSON” above."
        )
      );
    }
    mount.replaceChildren(box);
    setStatus(error.message, true);
  }


  /* ---------- Preview toolbar (absent in production pages) ---------- */

  function setStatus(message, isError) {
    const status = document.getElementById("render-status");
    if (!status) return;
    status.textContent = message;
    status.classList.toggle("is-error", Boolean(isError));
  }

  function updateToolbar(templateId, pages, compact, warnings) {
    const select = document.getElementById("template-select");
    if (select) select.value = templateId;
    document.querySelectorAll("[data-doc-link]").forEach((link) => {
      link.href = `${link.dataset.docLink}?${params}`;
      if (link.dataset.docLink.startsWith(DOCUMENT)) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
    const spacing = compact ? " · compact spacing" : "";
    const notes = warnings.length ? ` · ${warnings.join(" ")}` : "";
    setStatus(`About ${pages} page${pages === 1 ? "" : "s"}${spacing}${notes}`, warnings.length > 0);
  }

  function replaceUrl() {
    try {
      history.replaceState(null, "", `?${params}`);
    } catch {
      // Some file:// contexts refuse URL changes; the preview still updates.
    }
  }

  function setupToolbar() {
    const select = document.getElementById("template-select");
    if (select) {
      ACTIVE_TEMPLATES.forEach((template) => select.append(new Option(template.name, template.id)));
      select.addEventListener("change", () => {
        params.set("template", select.value);
        replaceUrl();
        if (currentData) renderResume(currentData, urlOverrides()).catch(showLoadError);
      });
    }

    const fileInput = document.getElementById("data-file");
    if (fileInput) {
      fileInput.addEventListener("change", async () => {
        const file = fileInput.files[0];
        if (!file) return;
        try {
          const data = JSON.parse(await file.text());
          writeStorage(data);
          params.set("data", "local");
          replaceUrl();
          await renderResume(data, urlOverrides());
        } catch (error) {
          setStatus(`Could not read ${file.name}: ${error.message}`, true);
        }
        fileInput.value = "";
      });
    }

    const printButton = document.getElementById("print-button");
    if (printButton) printButton.addEventListener("click", () => window.print());
  }


  /* ---------- Start ---------- */

  window.renderResume = renderResume;
  if (params.get("embed") === "1" && !directRenderMode) root.classList.add("is-embed");
  if (PAGES_VIEW && !directRenderMode) root.classList.add("is-pages");
  if (!directRenderMode) setupToolbar();
  if (params.get("embed") === "1" && !directRenderMode) {
    window.addEventListener("message", async (event) => {
      const message = event.data;
      if (
        event.source !== window.parent
        || event.origin !== location.origin
        || message?.type !== "QTS_RESUME_TEMPLATE_RENDER"
        || typeof message.requestId !== "string"
        || !message.document
        || typeof message.document !== "object"
        || typeof message.template !== "string"
      ) return;

      try {
        const rendered = await renderResume(message.document, { template: message.template });
        // A newer request replaced this one; its answer follows.
        if (!rendered) return;
        window.parent.postMessage({
          type: "QTS_RESUME_TEMPLATE_RENDERED",
          requestId: message.requestId,
          ok: true,
          warnings: root.dataset.warnings || "",
          layout: rendered.layout,
        }, location.origin);
      } catch (reason) {
        const error = reason instanceof Error ? reason : new Error("The document could not be rendered.");
        showLoadError(error);
        window.parent.postMessage({
          type: "QTS_RESUME_TEMPLATE_RENDERED",
          requestId: message.requestId,
          ok: false,
          error: error.message,
        }, location.origin);
      }
    });
  } else if (!directRenderMode) {
    loadInitialData()
      .then((data) => renderResume(data, urlOverrides()))
      .catch(showLoadError);
  }
})();
