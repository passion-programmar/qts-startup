// Get JD category hint (manual mode, no Gemini). From the job title, the full JD and the category skills
// lists (the database copy the extension keeps), it finds the job's category and sub-area, ranks the
// Manager's candidates by their newest job titles, and picks who to tick: the 3 best fits plus anyone else
// scoring within 10% of #1, any category, no limit. It is only a hint: the Manager reviews and changes
// anything before Save.
// Tested on 255 live jobs against 3 independent judges (2026-12-22). Loaded by the service worker and its tests.
// (2026-12-23, the Manager's idea) Each candidate also gets estimated skills: the skill list's technologies of the
// sub-areas their titles show (newer titles count more). The job's technologies are compared with them one by one;
// that match adds to the title score. On 378 judged jobs: fewer weak ticks and fewer missed fits on every set.
(function initCategoryHint(root) {
  const DEVOPS = 'DevOps / Cloud', AI = 'AI / ML', BACK = 'Backend', FULL = 'Full Stack';
  // Ticked: the 3 best fits, plus anyone else scoring within 10% of #1 (any category, no limit).
  const BEST_FIT_COUNT = 3;
  const TICK_RATIO = 0.9;
  const MAX_TITLES = 4;
  const RECENCY = [1, 0.7, 0.5, 0.35];
  const P = { home: 1, tok: 2, neighbour: 0.6, second: 0.5, coreMin: 9, coreLead: 1.5, skills: 6, otherTitle: 0.3 };

  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const wordsRegex = (names, caseSensitive) => new RegExp(`(?<![A-Za-z0-9])(${names.map(esc).join('|')})(?![A-Za-z0-9])`, caseSensitive ? '' : 'i');
  const namesOf = (t) => [t.name, ...(t.aliases || [])].filter((n) => typeof n === 'string' && n.trim());
  // Words that only say the job uses AI count less towards the AI / ML category.
  const USES_AI = /^(ai agents?|agentic( ai)?|multi-agent( systems)?|llms?|large language models?|mcp|model context protocol|generative ai|genai|gen ai|foundation models?|conversational ai|agent frameworks?|ai assistants?|chatbots?|copilots?)$/i;

  // Title → sub-area, for job titles and candidates' titles.
  // (2026-12-23) Extended from real job titles (saved bids and jobs, and 40 companies' job boards). The first
  // match in a category is that title's sub-area, so specific rules come before general ones.
  const TITLE_SUB = [
    [AI, 'LLM / GenAI', /\b(llm|llms|gen ?ai|generative|agentic|agents?|prompt|knowledge engineer|context engineer|ai safety|ai evaluation|evals?)\b/i],
    [AI, 'Speech & Audio', /\b(speech|asr|tts|audio|voice)\b/i],
    [AI, 'Computer Vision', /\b(computer vision|vision|image|imaging|perception|cv)\b/i],
    [AI, 'NLP', /\b(nlp|natural language|computational linguist)\b/i],
    [AI, 'Search, Ranking & Recommendation', /\b(search engineer|search relevance|search quality|relevance|ranking|recommend\w*|recsys|personali[sz]ation)\b/i],
    [AI, 'Robotics, Autonomy & Reinforcement Learning', /\b(robotics?|robots?|autonomy|autonomous|reinforcement learning|rl engineer|motion planning|simulation)\b/i],
    [AI, 'MLOps & ML Infrastructure', /\b(mlops|llmops|ml platform|ml infrastructure|ai platform|inference|model serving|on-device)\b/i],
    [AI, 'Data Engineering', /\b(data engineer|data engineering|data developer|etl|data platform|analytics engineer|analytical engineer|big data|data architect|data warehouse|dwh|databricks|snowflake|spark)\b/i],
    [AI, 'Data Science', /\b(data scientist|data science|statistician|decision scientist|quantitative|quant researcher|forecasting|abuse scientist|measurement scientist)\b/i],
    [AI, 'Analytics & BI', /\b(analyst|analytics|bi)\b/i],
    [AI, 'ML Engineering & Deep Learning', /\b(machine learning|ml|mle|deep learning|applied ai|ai|aiml|research engineer|research scientist|applied scientist)\b/i],
    [DEVOPS, 'Database Administration & Reliability', /\b(dba|database admin\w*|database reliability|dbre|database operations|database support)\b/i],
    [DEVOPS, 'IT Systems, Identity & Tools Administration', /\b(atlassian|jira|confluence|m365|microsoft 365|office 365|okta|identity (and|&) access|iam|identity engineer|it (systems|ops|operations|support)|endpoint|workplace engineer)\b/i],
    [DEVOPS, 'Site Reliability & Incident Management', /\b(sre|site reliability|reliability|production engineer|chaos|incident)\b/i],
    [DEVOPS, 'HPC & GPU Infrastructure', /\b(hpc|high[- ]performance computing|gpu infrastructure|gpu platform|gpu clusters?|heterogeneous computing)\b/i],
    [DEVOPS, 'Platform Engineering & Developer Experience', /\b(platform|developer experience|devex|engineering productivity|developer productivity)\b/i],
    [DEVOPS, 'Kubernetes & Containers', /\b(kubernetes|k8s|containers?|openshift|orchestration|cluster|docker)\b/i],
    [DEVOPS, 'Infrastructure as Code & Configuration Management', /\b(automation|terraform|infrastructure as code|iac|ansible|puppet|chef|crossplane|configuration management|control plane)\b/i],
    [DEVOPS, 'CI/CD, GitOps & Release Engineering', /\b(release|build|ci\/cd|deployment engineer|gitops|jenkins)\b/i],
    [DEVOPS, 'DevSecOps & Cloud Security', /\b(devsecops|security|secops|cyber)\b/i],
    [DEVOPS, 'Observability & Monitoring', /\b(observability|monitoring|(?<!web )performance engineer\w*)\b/i],
    [DEVOPS, 'FinOps & Cloud Cost', /\b(finops|cloud cost)\b/i],
    [DEVOPS, 'Networking & Service Mesh', /\b(network|networking|lan|wan|noc|cdn|dns|firewalls?|service mesh|sd-wan)\b/i],
    [DEVOPS, 'Linux, Systems & On-prem Infrastructure', /\b(systems|system engineer|system administrator|sysadmin|linux|infrastructure support|data ?cent(er|re)|datacenter|storage|backup|on-?prem\w*|bare[- ]?metal|virtuali[sz]ation|vmware|windows server)\b/i],
    [DEVOPS, 'Cloud Infrastructure & Architecture', /\b(cloud|aws|azure|gcp|infrastructure|infra)\b/i],
    [BACK, 'C / C++ & systems programming', /(\bc\+\+|\bc\/c\+\+|\bcpp\b|\bembedded\b|\bfirmware\b|\bsystems programm\w*|\bsystems software\b|\blow[- ]latency\b|\bkernel\b|\bdevice drivers?\b|\bgpu software\b|\beda\b|\bcompilers?\b|\bdevelopment tools software\b)/i],
    [BACK, 'Enterprise platforms (Salesforce, SAP, ServiceNow, NetSuite)', /\b(salesforce|apex|lightning|mulesoft|sap|abap|servicenow|netsuite|dynamics 365|dynamics crm|power platform|power apps)\b/i],
    [BACK, 'Blockchain & Web3', /\b(blockchain|web3|solidity|smart contracts?|crypto|defi|ethereum|solana)\b/i],
    [BACK, 'Java / JVM (Spring, Kotlin)', /\b(java|kotlin|spring|jvm)\b/i],
    [BACK, '.NET / C#', /(\.net|\bc#|\bdotnet)/i],
    [BACK, 'Python backend (Django, FastAPI, Flask)', /\b(python|django|fastapi)\b/i],
    [BACK, 'Node.js / TypeScript backend', /\b(node|nodejs|node\.js|nestjs)\b/i],
    [BACK, 'Go & Rust backend', /\b(go|golang|rust)\b/i],
    [BACK, 'PHP & Ruby backend (Laravel, Symfony, Rails)', /\b(php|ruby|rails|laravel|symfony)\b/i],
    [BACK, 'Elixir, Scala, functional & mainframe', /\b(scala|elixir|erlang|clojure|haskell|cobol|mainframe)\b/i],
    [BACK, 'Messaging, streaming & workflows', /\b(streaming|kafka|messaging|event[- ]driven)\b/i],
    [BACK, 'NoSQL, caching & search', /\b(elasticsearch|opensearch|solr|redis|nosql|search (backend|infrastructure|platform)|data search)\b/i],
    [BACK, 'Relational databases & SQL', /\b(database (developer|engineer)|sql|pl\/sql|t-sql|postgres\w*|mysql|oracle (developer|database))\b/i],
    [BACK, 'APIs, integration, auth & payments', /\b(apis?|integrations?|middleware|payments?|billing|checkout)\b/i],
    [BACK, 'Architecture & distributed systems', /\b(software architect|backend architect|enterprise architect|technical architect|application architect|distributed systems?|microservices?)\b/i],
    [FULL, 'Cross-platform, desktop & browser extensions (web tech)', /\b(react native|ionic|electron|desktop|browser extensions?|chrome extensions?|cordova|capacitor)\b/i],
    [FULL, 'React ecosystem', /\b(react|next\.?js)\b/i],
    [FULL, 'Angular ecosystem', /\bangular\b/i],
    [FULL, 'Vue ecosystem', /\b(vue|nuxt)\b/i],
    [FULL, 'Svelte, Solid, Astro & legacy frameworks', /\b(svelte|sveltekit|solidjs|astro|jquery|ember)\b/i],
    [FULL, 'Native mobile (iOS, Android, Flutter)', /\b(ios|android|mobile|flutter|swift|swiftui|kotlin multiplatform)\b/i],
    [FULL, 'QA & test automation', /\b(qa|sdet|test automation|automation tester|test engineer|testing engineer|quality engineer|quality assurance|engineer in test|software tester|tester)\b/i],
    [FULL, 'CMS & e-commerce', /\b(wordpress|shopify|magento|drupal|webflow|aem|sitecore|cms|e-?commerce|woocommerce|bigcommerce)\b/i],
    [FULL, 'Web graphics, animation & data visualization', /\b(creative (developer|technologist)|webgl|three\.?js|data visuali[sz]ation|graphics|animation)\b/i],
    [FULL, 'Styling, UI libraries, design systems & accessibility', /\b(design engineer|design systems?|ux engineer|ui\/ux|accessibility)\b/i],
    [FULL, 'Front-end tooling, testing & performance', /\b(web performance|frontend platform|frontend infrastructure|front-end tooling|build tooling)\b/i],
    [FULL, 'Server-side web frameworks & server-rendered UI', /\b(blazor|htmx|livewire|hotwire|thymeleaf)\b/i],
    [FULL, 'Full-stack JavaScript/TypeScript & BaaS', /(\bfull[\s_-]?stack|\bmern\b|\bjavascript\b|\btypescript\b)/i],
    [FULL, 'Core web platform & rendering', /\b(front[\s-]?end|frontend|ui (engineer|developer)|web (developer|engineer)|website)\b/i],
  ];
  const DEVOPS_CORE = ['Infrastructure as Code & Configuration Management', 'Kubernetes & Containers', 'CI/CD, GitOps & Release Engineering'];
  const NEIGHBOUR = { [BACK]: FULL, [FULL]: BACK };

  // JD sections: requirements count 1.5x, company and benefits 0.5x.
  const REQ = /(requirement|qualification|responsibilit|what you('|’)?ll do|what you will do|you will|your role|the role|role overview|skills|experience|must[- ]have|nice[- ]to[- ]have|tech stack|technologies|stack|what we('|’)?re looking for|looking for|about you|who you are|your profile|what you bring|key duties)/i;
  const COMPANY = /(about us|about the company|who we are|our company|our story|our mission|benefits|perks|what we offer|why join|why you('|’)?ll love|compensation|equal opportunit|diversity|our values|life at)/i;
  function sectionsOf(text) {
    const out = []; let mult = 1; let buf = [];
    for (const line of String(text || '').split(/\r?\n/)) {
      const l = line.trim();
      const heading = l.length > 0 && l.length <= 70 && !/[.!?]$/.test(l) && (REQ.test(l) || COMPANY.test(l));
      if (heading) {
        if (buf.length) out.push({ text: buf.join('\n'), mult });
        buf = [l]; mult = COMPANY.test(l) && !REQ.test(l) ? 0.5 : REQ.test(l) ? 1.5 : 1;
      } else buf.push(line);
    }
    if (buf.length) out.push({ text: buf.join('\n'), mult });
    return out;
  }

  // Title words for the direct title-to-title match (level words and plain "engineer/developer" left out).
  const norm = (s) => ` ${String(s).toLowerCase()} `
    .replace(/ci\/cd/g, ' cicd ').replace(/full[\s-]?stack/g, ' fullstack ').replace(/back[\s-]?end/g, ' backend ').replace(/front[\s-]?end/g, ' frontend ')
    .replace(/machine learning/g, ' ml ').replace(/artificial intelligence/g, ' ai ').replace(/site reliability( engineering)?/g, ' sre ')
    .replace(/generative ai|gen ai/g, ' genai ').replace(/large language models?|\bllms\b/g, ' llm ').replace(/\bk8s\b/g, ' kubernetes ')
    .replace(/data scien(tist|ce)/g, ' datascience ').replace(/computer vision/g, ' vision ').replace(/node\.?js/g, ' node ')
    .replace(/c#|\.net|dotnet/g, ' dotnet ').replace(/golang/g, ' go ').replace(/\bagents?\b|\bagentic\b/g, ' agent ').replace(/dev ?ops/g, ' devops ');
  const STOP = new Set('senior sr junior jr lead staff principal mid middle head chief i ii iii iv v intern associate expert engineer engineering developer development software and with for the of in a an to at on or remote hybrid'.split(' '));
  const toks = (s) => new Set(norm(s).split(/[^a-z0-9+]+/).filter((w) => w && !STOP.has(w)));
  const EXTRA_VOCAB = ['cloud', 'platform', 'automation', 'kubernetes', 'security', 'network', 'support', 'systems', 'data', 'datascience', 'analyst', 'applied', 'research', 'vision', 'agent', 'genai', 'llm', 'ml', 'ai', 'mlops', 'sre', 'devops', 'backend', 'frontend', 'fullstack', 'python', 'java', 'go', 'node', 'dotnet', 'architect', 'solutions', 'infrastructure', 'reliability', 'image', 'processing', 'deep', 'learning', 'integration', 'web', 'mobile'];

  /** Builds the hint from the skills route's payload: { version, categories: [{ name, skills }], shared }. */
  function createCategoryHint(lists) {
    // Fixed order: when a job title fits two categories, the first one here is the main one (as tested).
    const ORDER = [DEVOPS, AI, BACK, FULL];
    const orderOf = (name) => { const i = ORDER.indexOf(name); return i < 0 ? ORDER.length : i; };
    const categories = (Array.isArray(lists?.categories) ? lists.categories : [])
      .filter((c) => typeof c?.name === 'string' && c.skills && Array.isArray(c.skills.subareas))
      .sort((a, b) => orderOf(a.name) - orderOf(b.name));
    if (!categories.length) return null;
    const catNames = categories.map((c) => c.name);
    const listed = new Set(catNames.map((n) => n.toLowerCase()));
    const tech = [];
    const SUB_TECH = {}; // "Category|Sub-area" → its technologies (keys)
    for (const c of categories) for (const sa of c.skills.subareas) for (const t of sa.technologies || []) {
      const names = namesOf(t); if (!names.length) continue;
      (SUB_TECH[`${c.name}|${sa.name}`] ??= []).push(names[0].toLowerCase());
      tech.push({ key: names[0].toLowerCase(), re: wordsRegex(names, t.ambiguous === true), cats: [c.name], sub: sa.name, w: 3, wCat: c.name === AI && USES_AI.test(t.name) ? 1 : 3, frontend: c.name === FULL });
    }
    for (const t of lists.shared?.shared || []) {
      const names = namesOf(t); const cats = (t.categories || []).filter((n) => listed.has(String(n).toLowerCase()));
      if (names.length && cats.length) tech.push({ re: wordsRegex(names, t.ambiguous === true), cats, sub: null, w: cats.length === 2 ? 1 : 0.3 });
    }
    for (const t of lists.shared?.aiAssistants || []) {
      const names = namesOf(t);
      if (names.length && listed.has(AI.toLowerCase())) tech.push({ re: wordsRegex(names, t.ambiguous === true), cats: [AI], sub: null, w: 0.3 });
    }
    const titleCat = categories.filter((c) => (c.skills.titleWords || []).length).map((c) => [c.name, wordsRegex(c.skills.titleWords, false)]);
    const vocab = new Set([...categories.flatMap((c) => c.skills.titleWords || []), ...EXTRA_VOCAB].flatMap((w) => [...toks(w)]));

    const subsOfTitle = (title) => {
      const out = TITLE_SUB.filter(([, , re]) => re.test(title)).map(([c, s]) => ({ c, s }));
      if (/\b(ml|machine learning) operations\b/i.test(title)) out.unshift({ c: AI, s: 'MLOps & ML Infrastructure' });
      return out;
    };
    const catsOfTitle = (title) => [...new Set([
      ...titleCat.filter(([, re]) => re.test(title)).map(([c]) => c),
      ...subsOfTitle(title).map((x) => x.c),
      ...(/\b(orchestration|cluster)\b/i.test(title) ? [DEVOPS] : []),
    ])].filter((c) => listed.has(c.toLowerCase()));
    // A title with no category word but a plain developer role counts for Backend and Full Stack.
    const candidateCats = (title) => {
      const c = catsOfTitle(title);
      return c.length || !/\b(software (engineer|developer)|developer|programmer|swe|sde|software development engineer|forward deployed|member of technical staff|founding engineer|product engineer|applications? (engineer|developer)|distinguished engineer|tech(nical)? lead)\b/i.test(title) ? c : [BACK, FULL];
    };
    const overlap = (jobT, title) => { if (!jobT.size) return 0; const t = toks(title); let n = 0; for (const w of jobT) if (t.has(w)) n += 1; return n / jobT.size; };

    function jobCategory(title, text) {
      title = String(title || '');
      const sections = sectionsOf(text);
      const fromTitle = catsOfTitle(title);
      const score = Object.fromEntries(catNames.map((c) => [c, 0])); let frontend = 0; const subScore = {}; const jobTech = {};
      for (const t of tech) {
        let mult = 0; for (const sec of sections) if (sec.mult > mult && t.re.test(sec.text)) mult = sec.mult;
        if (!mult) continue;
        for (const c of t.cats) score[c] += (t.wCat ?? t.w) * mult;
        if (t.frontend) frontend += (t.wCat ?? t.w) * mult;
        // Inside the category, "uses AI" words count fully for the sub-area.
        if (t.sub) subScore[`${t.cats[0]}|${t.sub}`] = (subScore[`${t.cats[0]}|${t.sub}`] || 0) + t.w * mult;
        // The job's own technologies, each with its section's weight (requirements count more).
        if (t.key) jobTech[t.key] = Math.max(jobTech[t.key] || 0, mult);
      }
      let cats = fromTitle;
      if (cats.includes(FULL) && /full[\s-]?stack|fullstack|front[\s-]?end|frontend|\b(angular|react|vue|next\.?js|svelte|ios|android|mobile|flutter|swift|qa|sdet|test automation|quality engineer|engineer in test|tester)\b/i.test(title)) cats = [FULL, ...cats.filter((c) => c !== FULL)];
      if (cats.includes(AI) && /\b(ai|ml|llm|machine learning)[\s/&-]+platform\b/i.test(title)) cats = [AI, ...cats.filter((c) => c !== AI)];
      if (!cats.length) {
        const ranked = Object.entries(score).sort((a, b) => b[1] - a[1]);
        if (ranked[0][1] >= 3) cats = ranked.filter(([, s]) => s >= 3 && s >= ranked[0][1] * 0.6).map(([c]) => c).slice(0, 2);
        if (frontend >= 6 && (score[BACK] || 0) >= 3 && !cats.includes(FULL) && listed.has(FULL.toLowerCase())) cats = [FULL, ...cats].slice(0, 2);
      }
      const main = cats[0];
      if (!main) return null;
      const titleSub = subsOfTitle(title).find((x) => x.c === main)?.s;
      const subs = Object.entries(subScore).filter(([k]) => k.startsWith(`${main}|`)).sort((a, b) => b[1] - a[1]);
      let sub = titleSub && (!subs.length || subs[0][1] < 6) ? titleSub : subs[0]?.[0].split('|')[1] || titleSub || null;
      // A specific sub-area in the job title wins over the JD's technologies (not the general AI/ML one).
      if (titleSub && !(main === AI && titleSub === 'ML Engineering & Deep Learning')) sub = titleSub;
      if (main === DEVOPS) {
        // DevOps by role; Kubernetes / automation only when the JD is mainly about it.
        const roles = subs.filter(([k]) => !DEVOPS_CORE.includes(k.split('|')[1]));
        const lead = roles[0] && roles[0][1] >= 6 && (!roles[1] || roles[0][1] >= roles[1][1] * 1.5);
        sub = titleSub || (lead ? roles[0][0].split('|')[1] : null);
        if (!titleSub) {
          const core = subs.filter(([k]) => DEVOPS_CORE.slice(0, 2).includes(k.split('|')[1]));
          if (core[0] && core[0][1] >= P.coreMin && core[0][1] >= (roles[0]?.[1] || 0) * P.coreLead) sub = core[0][0].split('|')[1];
        }
      }
      let second = cats[1] || null;
      if (!second) {
        const other = Object.entries(score).filter(([c]) => c !== main).sort((a, b) => b[1] - a[1])[0];
        if (other && other[1] >= 6 && other[1] >= score[main] * 0.6) second = other[0];
      }
      return { category: main, subarea: sub, second, title, jobTech };
    }

    // A candidate's estimated skills: the technologies of the sub-areas their titles show (a title with only a
    // category counts that category's technologies a little), newer titles more. Returns 0–1: how much of the
    // job's technologies (weighted) they cover.
    function skillsMatch(jobTech, titles) {
      const wanted = Object.entries(jobTech || {}); const total = wanted.reduce((s, [, w]) => s + w, 0);
      if (!total) return 0;
      const has = {};
      titles.forEach((t, i) => {
        const r = RECENCY[i]; let found = false;
        for (const x of subsOfTitle(t.title)) for (const k of SUB_TECH[`${x.c}|${x.s}`] || []) { has[k] = Math.max(has[k] || 0, r); found = true; }
        if (!found) for (const c of candidateCats(t.title)) for (const [key, keys] of Object.entries(SUB_TECH)) if (key.startsWith(`${c}|`)) for (const k of keys) has[k] = Math.max(has[k] || 0, P.otherTitle * r);
      });
      return wanted.reduce((s, [k, w]) => s + w * (has[k] || 0), 0) / total;
    }

    function rankCandidates(job, profiles) {
      const jobT = new Set([...toks(job.title)].filter((w) => vocab.has(w)));
      return profiles.map((p) => {
        const category = String(p.categoryName || '');
        const fitsAny = !listed.has(category.toLowerCase()); // Global (no list) fits any job.
        const titles = (Array.isArray(p.titles) ? p.titles : []).filter((t) => typeof t?.title === 'string').slice(0, MAX_TITLES);
        let score = 0; let subYears = 0; let subMatch = false;
        titles.forEach((t, i) => {
          const r = RECENCY[i];
          const cats = candidateCats(t.title);
          if (subsOfTitle(t.title).some((x) => x.c === job.category && x.s === job.subarea)) { score += 3 * r; subYears += Number(t.years) || 0; subMatch = true; }
          else if (cats.includes(job.category)) score += r;
          else if (NEIGHBOUR[job.category] && cats.includes(NEIGHBOUR[job.category])) score += P.neighbour * r;
          score += P.tok * r * overlap(jobT, t.title);
          if (job.second && cats.includes(job.second)) score += P.second * r;
        });
        score += Math.min(subYears, 10) * 0.1;
        score += P.skills * skillsMatch(job.jobTech, titles);
        const home = category === job.category;
        if (home) score += P.home;
        const inPool = home || fitsAny || subMatch
          || titles.some((t) => catsOfTitle(t.title).includes(job.category))
          || NEIGHBOUR[job.category] === category;
        if (fitsAny && score === 0) score = 0.5;
        return { id: p.id, score: Math.round(score * 1000) / 1000, inPool };
      }).filter((x) => x.inPool).sort((a, b) => b.score - a.score).map(({ id, score }, i) => ({ id, score, rank: i + 1 }));
    }

    /** job: { title, description }; profiles: [{ id, categoryName, titles: [{ title, years }] }]. Null = no hint. */
    function hintForJob(job, profiles) {
      const found = jobCategory(job?.title, job?.description);
      if (!found || !Array.isArray(profiles) || !profiles.length) return null;
      const ranked = rankCandidates(found, profiles.filter((p) => p && typeof p.id === 'string'));
      if (!ranked.length) return null;
      const top = ranked[0].score;
      const tickedIds = ranked.filter((r, i) => i < BEST_FIT_COUNT || r.score >= top * TICK_RATIO).map((r) => r.id);
      return { version: lists.version || null, category: found.category, subarea: found.subarea, second: found.second, ranked, tickedIds };
    }

    return { hintForJob, jobCategory, rankCandidates };
  }

  const api = { createCategoryHint, TICK_RATIO, BEST_FIT_COUNT };
  root.__qtsCategoryHint = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
