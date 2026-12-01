/* =============================================================================
   Template registry and layout options, shared by render.js and the gallery.

   A template is two things:
     1. templates/<id>.css: fonts, sizes and accent colour (design tokens only)
     2. defaults (below): how each part of the resume and letter is laid out
   Every default can be overridden per resume from the JSON (theme.<option>)
   or, for previews, a URL parameter with the same name.

   The registry retains every template so saved documents keep rendering. Only
   ACTIVE_RESUME_TEMPLATE_IDS are offered for new selections and Generation rotation.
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
    // Every template uses C (role and dates, then company and location): each part stands apart,
    // which ATS parsers need to tell the job title, company and dates apart. H (Template 14):
    // role, then "dates | location" at the end of the same line; the company alone below. I
    // (Template 16): "company ... location", then "role ... dates". J (Template 17): role, company, then
    // dates and location with their icons, each on its own line.
    entryLayout: { label: "Entry layout", values: ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"] },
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
    letterLayout: { label: "Letter layout", values: ["block", "modified"] },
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
  // contactOrder: the contact line's fields in this order (email, phone, location, linkedin, link);
  // hyphenBreaks: lines may break after a hyphen inside a word, as the original does;
  // repeatTitles: a section going on over a page break shows its title again on the new page;
  // columns: { side: [section keys] }: two columns, those sections in the narrow right one and the
  // rest in the wide left one, each column going on to the next page by itself;
  // pageTopDividers: false: an entry or skill group that starts a page has no divider above it }.
  const template = (id, name, description, fonts, defaults, page = {}) => ({ id, name, description, fonts, defaults, margins: page.margins, fill: page.fill, exactText: page.exactText, exactUnit: page.exactUnit, contactOrder: page.contactOrder, hyphenBreaks: page.hyphenBreaks, repeatTitles: page.repeatTitles, columns: page.columns, pageTopDividers: page.pageTopDividers });

  window.RESUME_TEMPLATES = [
    template("startup", "QTS Template 1",
      "Experience, Projects, Skills, Education · role and dates, then company and location · rows skills",
      "Arimo", {
        entryLayout: "C", headerStyle: "centered-plain", headerAlign: "center", contactStyle: "inline", titleStyle: "underline", titleCase: "upper", bulletStyle: "disc", itemStyle: "bordered", summaryStyle: "boxed", skillsLayout: "rows", skillDetail: "bracket", letterLayout: "block",
      }),
    template("centered", "QTS Template 4",
      "Skills, Experience, Projects, Education · role and dates, then company and location · compact skills",
      "Gelasio + Arimo", {
        entryLayout: "C", headerStyle: "centered-rules", headerAlign: "center", contactStyle: "inline", titleStyle: "band", titleCase: "title", bulletStyle: "disc", itemStyle: "plain", summaryStyle: "plain", skillsLayout: "rows", skillDetail: "dash", letterLayout: "modified",
      }),
    template("corporate", "QTS Template 5",
      "Education, Experience, Projects, Skills · role and dates, then company and location · rows skills",
      "Fira Sans", {
        entryLayout: "C", headerStyle: "side-bar", headerAlign: "start", contactStyle: "inline", titleStyle: "underbar", titleCase: "upper", bulletStyle: "disc", itemStyle: "bordered", summaryStyle: "boxed", skillsLayout: "rows", skillDetail: "colon", letterLayout: "block",
      }),
    template("ledger", "QTS Template 8",
      "Education, Skills, Experience, Projects · role and dates, then company and location · rows skills",
      "Tinos", {
        entryLayout: "C", headerStyle: "band", headerAlign: "start", contactStyle: "inline", titleStyle: "underbar", titleCase: "title", bulletStyle: "disc", itemStyle: "divided", summaryStyle: "plain", skillsLayout: "rows", skillDetail: "dash", letterLayout: "block",
      }),
    template("executive", "QTS Template 10",
      "Education, Skills, Experience, Projects · role and dates, then company and location · rows skills",
      "Gelasio + Arimo", {
        entryLayout: "C", headerStyle: "accent-top", headerAlign: "start", contactStyle: "inline", titleStyle: "plain", titleCase: "title", bulletStyle: "disc", itemStyle: "plain", summaryStyle: "quote", skillsLayout: "rows", skillDetail: "bracket", letterLayout: "block",
      }),
    template("graphite", "QTS Template 12",
      "Skills, Experience, Projects, Education · role and dates, then company and location · rows skills",
      "Gelasio + Arimo", {
        entryLayout: "C", headerStyle: "plain-rule", headerAlign: "start", contactStyle: "inline", titleStyle: "band", titleCase: "title", bulletStyle: "disc", itemStyle: "plain", summaryStyle: "quote", skillsLayout: "rows", skillDetail: "bracket", letterLayout: "modified",
      }),
    template("minimal", "QTS Template 2",
      "Experience, Projects, Skills, Education · role and dates, then company and location · compact skills",
      "Carlito", {
        entryLayout: "C", headerStyle: "accent-top", headerAlign: "start", contactStyle: "inline", titleStyle: "bar", titleCase: "upper", bulletStyle: "disc", itemStyle: "bordered", summaryStyle: "plain", skillsLayout: "rows", skillDetail: "dash", letterLayout: "block",
      }),
    template("nordic", "QTS Template 7",
      "Education, Experience, Projects, Skills · role and dates, then company and location · rows skills",
      "DejaVu Sans", {
        entryLayout: "C", headerStyle: "centered-rules", headerAlign: "center", contactStyle: "inline", titleStyle: "marker", titleCase: "upper", bulletStyle: "disc", itemStyle: "divided", summaryStyle: "quote", skillsLayout: "rows", skillDetail: "bracket", letterLayout: "block",
      }),
    template("academic", "QTS Template 11",
      "Education, Skills, Experience, Projects · role and dates, then company and location · rows skills",
      "Caladea", {
        entryLayout: "C", headerStyle: "centered-plain", headerAlign: "center", contactStyle: "inline", titleStyle: "topline", titleCase: "title", bulletStyle: "disc", itemStyle: "plain", summaryStyle: "boxed", skillsLayout: "rows", skillDetail: "colon", letterLayout: "block",
      }),
    template("classic", "QTS Template 3",
      "Education, Skills, Experience, Projects · role and dates, then company and location · rows skills",
      "Carlito + Caladea", {
        entryLayout: "C", headerStyle: "side-bar", headerAlign: "start", contactStyle: "inline", titleStyle: "flanked", titleCase: "title", bulletStyle: "disc", itemStyle: "plain", summaryStyle: "quote", skillsLayout: "rows", skillDetail: "dash", letterLayout: "block",
      }),
    template("qts-standard", "QTS Template 13",
      "Experience, Projects, Skills, Education · role and dates, then company and location · rows skills",
      "Arimo + Gelasio", {
        entryLayout: "C", headerStyle: "plain-rule", headerAlign: "start", contactStyle: "inline", titleStyle: "double", titleCase: "upper", bulletStyle: "disc", itemStyle: "plain", summaryStyle: "plain", skillsLayout: "rows", skillDetail: "colon", letterLayout: "block",
      }),
    template("creative", "QTS Template 6",
      "Education, Experience, Projects, Skills · role and dates, then company and location · rows skills",
      "Arimo + Archivo Black", {
        entryLayout: "C", headerStyle: "plain-rule", headerAlign: "start", contactStyle: "inline", titleStyle: "rule", titleCase: "upper", bulletStyle: "disc", itemStyle: "bordered", summaryStyle: "boxed", skillsLayout: "rows", skillDetail: "colon", letterLayout: "block",
      }),
    template("banded", "QTS Template 9",
      "Education, Skills, Experience, Projects · role and dates, then company and location · rows skills",
      "Carlito + Caladea", {
        entryLayout: "C", headerStyle: "centered-rules", headerAlign: "center", contactStyle: "inline", titleStyle: "bar", titleCase: "title", bulletStyle: "disc", itemStyle: "divided", summaryStyle: "plain", skillsLayout: "rows", skillDetail: "bracket", letterLayout: "block",
      }),
    // Measured from a FlowCV résumé (2026-11-29): Alegreya, centred header with contact icons,
    // grey band titles, "dates | location" beside the role, two skill columns, MM/YYYY dates.
    template("elegant", "QTS Template 14",
      "Experience, Projects, Education, Skills · role with dates and location, then company · two skill columns",
      "Alegreya", {
        entryLayout: "H", headerStyle: "centered-plain", headerAlign: "center", contactStyle: "inline", titleStyle: "band", titleCase: "upper", bulletStyle: "disc", itemStyle: "plain", summaryStyle: "plain", skillsLayout: "columns", skillDetail: "bracket", letterLayout: "block", dateFormat: "numeric",
      }, { margins: { top: 11.5, inline: 11.99, bottom: 11.5 }, fill: false, exactText: "alegreya" }),
    // Measured from a second FlowCV résumé (2026-11-30): Crimson Text, centred header with dot
    // separators, left titles over a rule, "dates | location" beside the role, "Category: items" rows.
    template("modern-serif", "QTS Template 15",
      "Experience, Projects, Education, Skills · role with dates and location, then company · rows skills",
      "Crimson Text", {
        entryLayout: "H", headerStyle: "centered-plain", headerAlign: "center", contactStyle: "inline", titleStyle: "rule", titleCase: "upper", bulletStyle: "disc", itemStyle: "plain", summaryStyle: "plain", skillsLayout: "rows", skillDetail: "bracket", letterLayout: "block", dateFormat: "numeric",
      }, { margins: { top: 11.24, inline: 10, bottom: 11.5 }, fill: false, exactText: "crimson-text" }),
    // Measured from an Enhancv résumé (2026-12-01): Gelasio name and centred titles over a full-width
    // rule, PT Sans text, contact items apart by drawn dots, "company ... city" then "role ... dates",
    // "Category — items" skills. Its own sizes (13.95 / 11.42 / 9.51 / 8.25pt), the one template
    // that does not use the shared sizes (asked 2026-12-01).
    template("professional", "QTS Template 16",
      "Experience, Projects, Skills, Education · company and location, then role and dates · dash skills",
      "Gelasio + PT Sans", {
        entryLayout: "I", headerStyle: "centered-plain", headerAlign: "center", contactStyle: "inline", titleStyle: "rule", titleCase: "title", bulletStyle: "disc", itemStyle: "plain", summaryStyle: "plain", skillsLayout: "dash", skillDetail: "bracket", letterLayout: "block", dateFormat: "month-hyphen",
      }, { margins: { top: 9.7896, inline: 10.5833, bottom: 15 }, fill: false, exactText: ["gelasio", "pt-sans"], exactUnit: 0.634308, contactOrder: ["phone", "email", "linkedin", "location", "link"], hyphenBreaks: true }),
    // Measured from a second Enhancv résumé (2026-12-01, its "double column" design): Gelasio name,
    // titles and roles, PT Sans text, contact items with icons, uppercase titles over a 2px rule,
    // Experience on the left and Summary, Skills and Education on the right, dashed lines between
    // entries. Enhancv's own sizes, like Template 16.
    template("slate", "QTS Template 17",
      "Two columns: Experience, Projects | Summary, Skills, Education · role, company, then dates and place with icons · stacked skills",
      "Gelasio + PT Sans", {
        entryLayout: "J", headerStyle: "centered-plain", headerAlign: "start", contactStyle: "inline", titleStyle: "rule", titleCase: "upper", bulletStyle: "disc", itemStyle: "plain", summaryStyle: "plain", skillsLayout: "stack", skillDetail: "bracket", letterLayout: "block", dateFormat: "month-hyphen",
      }, { margins: { top: 9.525, inline: 10.5833, bottom: 15 }, fill: false, exactText: ["gelasio", "pt-sans"], exactUnit: 0.634308, contactOrder: ["phone", "email", "linkedin", "location", "link"], hyphenBreaks: true, columns: { side: ["summary", "skills", "education"] }, pageTopDividers: false }),
  ];
  window.ACTIVE_RESUME_TEMPLATE_IDS = [
    "startup", "minimal", "classic", "centered", "corporate", "creative",
    "nordic", "ledger", "banded", "executive", "academic", "graphite", "qts-standard", "elegant",
    "modern-serif", "professional", "slate",
  ];
})();
