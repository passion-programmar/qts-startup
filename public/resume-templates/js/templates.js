/* =============================================================================
   Template registry and layout options, shared by render.js and the gallery.

   A template is two things:
     1. templates/<id>.css: fonts, sizes and accent colour (design tokens only)
     2. defaults (below): how each part of the resume and letter is laid out
   Every default can be overridden per resume from the JSON (theme.<option>)
   or, for previews, a URL parameter with the same name.

   The registry retains every template so saved documents keep rendering. Only
   ACTIVE_RESUME_TEMPLATE_IDS are offered for new selections and Generation rotation.

   Renumbered 2026-12-10 (older comments here and in base.css / render.js still use the old
   numbers): old 2 → 1 minimal, 3 → 2 classic, 8 → 3 ledger, 9 → 4 banded, 10 → 5 executive,
   11 → 6 academic, 12 → 7 graphite, 14 → 8 elegant, 15 → 9 modern-serif, 16 → 10 professional,
   17 → 11 slate. Retired: old 1 startup, 4 centered, 5 corporate, 6 creative, 7 nordic,
   13 qts-standard.
   ========================================================================== */
(() => {
  const FONTS = ["arial", "georgia", "times", "calibri", "cambria", "palatino", "verdana", "tahoma", "trebuchet", "mono"];

  window.RESUME_OPTIONS = {
    headerAlign: { label: "Header alignment", values: ["start", "center"] },
    headerStyle: {
      label: "Header",
      values: ["plain-rule", "accent-top", "band", "side-bar", "centered-rules", "centered-plain"],
    },
    contactStyle: { label: "Contact line", values: ["inline"] },
    titleStyle: {
      label: "Section titles",
      values: ["rule", "plain", "band", "bar", "pill", "flanked", "topline", "double", "overbar", "underbar", "marker", "underline"],
    },
    titleCase: { label: "Title case", values: ["upper", "title", "lower"] },
    // Templates 1-13 (2026-12-10) use A, B, C, D or F so neighbours differ; each keeps role, company, place
    // and dates apart, which ATS parsers need to tell the job title, company and dates apart. H (Template 14 once):
    // role, then "dates | location" at the end of the same line; the company alone below. I
    // (Template 16): "company ... location", then "role ... dates". J (Template 17): role, company, then
    // dates and location with their icons, each on its own line.
    entryLayout: { label: "Entry layout", values: ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K"] },
    datePosition: { label: "Dates", values: ["inline", "below", "parentheses"] },
    // month = "Mar 2024 – Present"; numeric = "03/2024 – Present"; month-hyphen = "Mar 2024 - Present".
    dateFormat: { label: "Date format", values: ["month", "numeric", "month-hyphen"] },
    bulletStyle: { label: "Bullets", values: ["disc", "dash", "chevron"] },
    itemStyle: { label: "Entries", values: ["plain", "divided", "timeline", "bordered"] },
    summaryStyle: { label: "Summary", values: ["plain", "boxed", "quote"] },
    // columns (Template 14): two columns of groups, each a title line over "A, B, C". dash (Template
    // 16): "Category — A, B, C" per row, the items wrapping in their own column. stack (Template 17):
    // each group's title on its own line over "A, B, C", one group under the other.
    skillsLayout: { label: "Skills layout", values: ["rows", "compact", "grid", "bubbles", "columns", "dash", "stack"] },
    skillDetail: { label: "Skill details", values: ["colon", "dash", "bracket"] },
    letterLayout: { label: "Letter layout", values: ["block", "modified", "footer", "side", "formal", "banner", "grid"] },
    fontFamily: { label: "Body font", values: FONTS },
    headingFont: { label: "Heading font", values: FONTS },
    density: { label: "Density", values: ["auto", "normal", "compact"] },
  };

  // page (optional): { margins: { top, inline, bottom } in mm, instead of render.js BASE_MARGINS_MM;
  // fill: false keeps every gap as designed instead of spreading page 1 down to its end;
  // exactText: a metrics/<name>.js file (or several), so render.js sets line breaks and letter
  // positions from the fonts' exact widths (the same PDF on every computer);
  // exactUnit: pt per pixel of the original it copies, when that one is laid out in its own pixels
  // and scaled (Enhancv: 0.634308), so font sizes are rounded as the original rounds them;
  // exactTolerance: how far (px) a letter may print from its exact place inside a shared text box
  // (render.js EXACT_PIECE_TOLERANCE, 0.25, when absent); larger makes smaller PDFs;
  // contactOrder: the contact line's fields in this order (email, phone, location, linkedin, link);
  // hyphenBreaks: lines may break after a hyphen inside a word, as the original does;
  // repeatTitles: a section going on over a page break shows its title again on the new page;
  // columns: { side: [section keys] }: two columns, those sections in the narrow right one and the
  // rest in the wide left one, each column going on to the next page by itself;
  // pageTopDividers: false: an entry or skill group that starts a page has no divider above it;
  // summaryInHeader: true puts the summary in the header, before the contact line }.
  const template = (id, name, description, fonts, defaults, page = {}) => ({ id, name, description, fonts, defaults, margins: page.margins, fill: page.fill, exactText: page.exactText, exactUnit: page.exactUnit, exactTolerance: page.exactTolerance, contactOrder: page.contactOrder, hyphenBreaks: page.hyphenBreaks, repeatTitles: page.repeatTitles, columns: page.columns, pageTopDividers: page.pageTopDividers, summaryInHeader: page.summaryInHeader });

  window.RESUME_TEMPLATES = [
    template("startup", "Retired (old Template 1)",
      "Experience, Projects, Skills, Education · role and dates, then company and location · rows skills",
      "Arimo", {
        entryLayout: "C", headerStyle: "plain-rule", headerAlign: "start", contactStyle: "inline", titleStyle: "rule", titleCase: "upper", bulletStyle: "disc", itemStyle: "bordered", summaryStyle: "boxed", skillsLayout: "rows", skillDetail: "colon", letterLayout: "block", dateFormat: "month",
      }),
    template("centered", "Retired (old Template 4)",
      "Skills, Experience, Projects, Education · role and dates, then company and location · rows skills",
      "Gelasio + Arimo", {
        entryLayout: "C", headerStyle: "centered-rules", headerAlign: "center", contactStyle: "inline", titleStyle: "band", titleCase: "title", bulletStyle: "disc", itemStyle: "plain", summaryStyle: "plain", skillsLayout: "rows", skillDetail: "colon", letterLayout: "modified", dateFormat: "month-hyphen",
      }),
    template("corporate", "Retired (old Template 5)",
      "Education, Experience, Projects, Skills · role, then company | location | dates · rows skills",
      "Fira Sans", {
        entryLayout: "B", headerStyle: "band", headerAlign: "start", contactStyle: "inline", titleStyle: "underbar", titleCase: "title", bulletStyle: "disc", itemStyle: "bordered", summaryStyle: "boxed", skillsLayout: "rows", skillDetail: "colon", letterLayout: "block", dateFormat: "numeric",
      }),
    template("ledger", "QTS Template 3",
      "Education, Skills, Experience, Projects · summary in a dark header band, contact in a coral band · role and dates, then company and location · rows skills",
      "Arimo", {
        entryLayout: "C", headerStyle: "centered-plain", headerAlign: "start", contactStyle: "inline", titleStyle: "underline", titleCase: "upper", bulletStyle: "disc", itemStyle: "plain", summaryStyle: "plain", skillsLayout: "rows", skillDetail: "colon", letterLayout: "banner", dateFormat: "month",
      }, { fill: false, summaryInHeader: true }), // 2026-12-10: gaps not stretched; summary + contact in header bands
    template("executive", "QTS Template 5",
      "Education, Skills, Experience, Projects · role and dates, then company and location · rows skills",
      "Gelasio", {
        entryLayout: "C", headerStyle: "side-bar", headerAlign: "start", contactStyle: "inline", titleStyle: "flanked", titleCase: "upper", bulletStyle: "disc", itemStyle: "plain", summaryStyle: "quote", skillsLayout: "rows", skillDetail: "colon", letterLayout: "banner", dateFormat: "month",
      }),
    template("graphite", "QTS Template 7",
      "Skills, Experience, Projects, Education · role, then company | location | dates · rows skills",
      "Tinos + PT Sans", {
        entryLayout: "B", headerStyle: "accent-top", headerAlign: "start", contactStyle: "inline", titleStyle: "overbar", titleCase: "upper", bulletStyle: "disc", itemStyle: "plain", summaryStyle: "quote", skillsLayout: "rows", skillDetail: "colon", letterLayout: "formal", dateFormat: "numeric",
      }),
    template("minimal", "QTS Template 1",
      "Experience, Projects, Skills, Education · company and location, then role and dates · compact skills",
      "Carlito", {
        entryLayout: "D", headerStyle: "centered-plain", headerAlign: "center", contactStyle: "inline", titleStyle: "plain", titleCase: "title", bulletStyle: "disc", itemStyle: "bordered", summaryStyle: "plain", skillsLayout: "compact", skillDetail: "colon", letterLayout: "block", dateFormat: "numeric",
      }),
    template("nordic", "Retired (old Template 7)",
      "Education, Experience, Projects, Skills · role (dates), then company · location · compact skills",
      "DejaVu Sans", {
        entryLayout: "F", headerStyle: "plain-rule", headerAlign: "start", contactStyle: "inline", titleStyle: "bar", titleCase: "title", bulletStyle: "disc", itemStyle: "divided", summaryStyle: "quote", skillsLayout: "compact", skillDetail: "colon", letterLayout: "block", dateFormat: "month",
      }),
    template("academic", "QTS Template 6",
      "Education, Skills, Experience, Projects · summary under the headline, contact in a slate band · role | company, location and dates on one line · compact skills",
      "PT Sans", {
        entryLayout: "A", headerStyle: "centered-plain", headerAlign: "start", contactStyle: "inline", titleStyle: "rule", titleCase: "title", bulletStyle: "disc", itemStyle: "plain", summaryStyle: "plain", skillsLayout: "compact", skillDetail: "colon", letterLayout: "footer", dateFormat: "month-hyphen",
      }, { fill: false, summaryInHeader: true }), // 2026-12-10: summary + contact band in the header, gaps not stretched
    template("classic", "QTS Template 2",
      "Education, Skills, Experience, Projects · role | company, location and dates on one line · rows skills",
      "Caladea + Carlito", {
        entryLayout: "A", headerStyle: "side-bar", headerAlign: "start", contactStyle: "inline", titleStyle: "underbar", titleCase: "upper", bulletStyle: "disc", itemStyle: "plain", summaryStyle: "quote", skillsLayout: "rows", skillDetail: "colon", letterLayout: "formal", dateFormat: "month",
      }),
    template("qts-standard", "Retired (old Template 13)",
      "Experience, Projects, Skills, Education · role and dates, then company and location · rows skills",
      "Arimo + Gelasio", {
        entryLayout: "C", headerStyle: "centered-plain", headerAlign: "start", contactStyle: "inline", titleStyle: "underline", titleCase: "upper", bulletStyle: "disc", itemStyle: "plain", summaryStyle: "plain", skillsLayout: "rows", skillDetail: "colon", letterLayout: "block", dateFormat: "month",
      }),
    template("creative", "Retired (old Template 6)",
      "Education, Experience, Projects, Skills · company and location, then role and dates · rows skills",
      "Archivo Black + Arimo", {
        entryLayout: "D", headerStyle: "accent-top", headerAlign: "start", contactStyle: "inline", titleStyle: "marker", titleCase: "title", bulletStyle: "disc", itemStyle: "bordered", summaryStyle: "boxed", skillsLayout: "rows", skillDetail: "colon", letterLayout: "block", dateFormat: "month",
      }),
    template("banded", "QTS Template 4",
      "Education, Skills, Experience, Projects · company and location, then role and dates · rows skills",
      "Caladea", {
        entryLayout: "D", headerStyle: "centered-rules", headerAlign: "center", contactStyle: "inline", titleStyle: "topline", titleCase: "title", bulletStyle: "disc", itemStyle: "divided", summaryStyle: "plain", skillsLayout: "rows", skillDetail: "colon", letterLayout: "footer", dateFormat: "numeric",
      }, { fill: false }), // 2026-12-10: gaps stay 10/4/6pt, page 1 is not stretched
    // Measured from a FlowCV résumé (2026-11-29): Alegreya, centred header with contact icons,
    // grey band titles, two skill columns, MM/YYYY dates. 2026-12-10: the dates beside the role and
    // the location beside the company (layout K; was "dates | location" beside the role, H).
    template("elegant", "QTS Template 8",
      "Experience, Projects, Education, Skills · role with dates, then company with location · two skill columns",
      "Alegreya", {
        entryLayout: "K", headerStyle: "centered-plain", headerAlign: "center", contactStyle: "inline", titleStyle: "band", titleCase: "upper", bulletStyle: "disc", itemStyle: "plain", summaryStyle: "plain", skillsLayout: "columns", skillDetail: "bracket", letterLayout: "side", dateFormat: "numeric",
      }, { margins: { top: 12, inline: 10, bottom: 11 }, fill: false, exactText: "alegreya" }),
    // Measured from a second FlowCV résumé (2026-11-30): Crimson Text, centred header with dot
    // separators, left titles over a rule, "Category: items" rows. 2026-12-10: the dates beside the role
    // and the location beside the company (layout K, as Template 14; was "dates | location", H).
    template("modern-serif", "QTS Template 9",
      "Experience, Projects, Education, Skills · role with dates, then company with location · rows skills",
      "Crimson Text", {
        entryLayout: "K", headerStyle: "centered-plain", headerAlign: "center", contactStyle: "inline", titleStyle: "rule", titleCase: "upper", bulletStyle: "disc", itemStyle: "plain", summaryStyle: "plain", skillsLayout: "rows", skillDetail: "bracket", letterLayout: "grid", dateFormat: "numeric",
      }, { margins: { top: 12, inline: 10, bottom: 11 }, fill: false, exactText: "crimson-text" }),
    // Measured from an Enhancv résumé (2026-12-01): Gelasio name and centred titles over a full-width
    // rule, PT Sans text, contact items apart by drawn dots, "company ... city" then "role ... dates",
    // "Category — items" skills. Its own sizes (13.95 / 11.42 / 9.51 / 8.25pt), the one template
    // that does not use the shared sizes (asked 2026-12-01).
    template("professional", "QTS Template 10",
      "Experience, Projects, Skills, Education · company and location, then role and dates · Category: skills rows",
      "Gelasio + PT Sans", {
        entryLayout: "I", headerStyle: "centered-plain", headerAlign: "center", contactStyle: "inline", titleStyle: "rule", titleCase: "title", bulletStyle: "disc", itemStyle: "plain", summaryStyle: "plain", skillsLayout: "dash", skillDetail: "bracket", letterLayout: "block", dateFormat: "month-hyphen",
      }, { margins: { top: 12, inline: 10, bottom: 11 }, fill: false, exactText: ["gelasio", "pt-sans"], exactUnit: 0.634308, contactOrder: ["location", "email", "linkedin", "phone", "link"], hyphenBreaks: true }),
    // Measured from a second Enhancv résumé (2026-12-01, its "double column" design): Gelasio name,
    // titles and roles, PT Sans text, contact items with icons, uppercase titles over a 2px rule,
    // Experience on the left and Summary, Skills and Education on the right, dashed lines between
    // entries. Enhancv's own sizes, like Template 16.
    template("slate", "QTS Template 11",
      "Two columns: Experience, Projects | Summary, Skills, Education · role, company, then dates and place with icons · stacked skills",
      "Gelasio + PT Sans", {
        entryLayout: "J", headerStyle: "centered-plain", headerAlign: "start", contactStyle: "inline", titleStyle: "rule", titleCase: "upper", bulletStyle: "disc", itemStyle: "plain", summaryStyle: "plain", skillsLayout: "stack", skillDetail: "bracket", letterLayout: "side", dateFormat: "month-hyphen",
      }, { margins: { top: 12, inline: 10, bottom: 11 }, fill: false, exactText: ["gelasio", "pt-sans"], exactUnit: 0.634308, contactOrder: ["location", "email", "linkedin", "phone", "link"], hyphenBreaks: true, repeatTitles: true, columns: { side: ["summary", "skills", "education"] }, pageTopDividers: false, exactTolerance: 0.35 }), // 0.35: two dense columns stay under 95 KB (2026-12-10)
    // Template 12 (2026-12-10): section titles in a left column (base.css 10g), light-blue header band.
    template("swiss", "QTS Template 12",
      "Experience, Projects, Skills, Education · titles in a left column · role and dates, then company and location · rows skills",
      "Fira Sans", {
        entryLayout: "C", headerStyle: "band", headerAlign: "start", contactStyle: "inline", titleStyle: "plain", titleCase: "upper", bulletStyle: "disc", itemStyle: "plain", summaryStyle: "plain", skillsLayout: "rows", skillDetail: "colon", letterLayout: "grid", dateFormat: "numeric",
      }, { fill: false }),
  ];
  window.ACTIVE_RESUME_TEMPLATE_IDS = [
    // Retired 2026-12-10 (still print for old documents): startup, centered, corporate, creative, nordic, qts-standard.
    "minimal", "classic", "ledger", "banded", "executive", "academic", "graphite", "elegant",
    "modern-serif", "professional", "slate", "swiss",
  ];
})();
