(function initQtsGenerationChatGpt(global) {
  // The server composes the contract, so a current extension must not send a legacy server's prompt.
  function generationContractIssue(result) {
    return result?.resumeJsonVersion === 2
      ? ''
      : 'The QTS server returned an outdated Generation contract. Rebuild or update the QTS server to the V2 résumé version before retrying.';
  }

  function buildTaskMarker(generationId) {
    const id = String(generationId || '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(id)) return '';
    return `QTS_GENERATION_ID: ${id}`;
  }

  function buildTaskPrompt(prompt, generationId) {
    const source = String(prompt || '').trim();
    const marker = buildTaskMarker(generationId);
    if (!source || !marker) return '';
    return [
      marker,
      'The identifier above is transport metadata. Do not include it in the output JSON.',
      'This is a new, independent job in the same conversation. Ignore all earlier job-specific prompts and answers. Use only the instructions and candidate/job data in this message, and return documents only for this job.',
      '',
      source,
    ].join('\n');
  }

  function isRecord(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  }

  // ChatGPT's answer can carry invisible characters (a copy button, zero-width marks).
  function stripInvisible(value) {
    return String(value || '')
      .replace(/\uFEFF/g, '')
      .replace(/[\u200B-\u200D\u2060]/g, '');
  }

  // ChatGPT sometimes writes a raw line break or tab inside a JSON string, which JSON.parse
  // rejects, or a non-breaking space between tokens. Escape the line breaks and tabs inside
  // strings, replace a non-breaking space outside them, and leave every other character as is.
  function escapeControlsInStrings(value) {
    let result = '';
    let inString = false;
    let escaped = false;
    for (const character of value) {
      if (!inString) {
        if (character === '"') inString = true;
        // A non-breaking space is not JSON whitespace.
        result += character === '\u00A0' ? ' ' : character;
        continue;
      }
      if (escaped) {
        result += character;
        escaped = false;
        continue;
      }
      if (character === '\\') {
        result += character;
        escaped = true;
        continue;
      }
      if (character === '"') {
        result += character;
        inString = false;
        continue;
      }
      // Any raw control character (a line break, a tab, a form feed) is escaped the way JSON wants it.
      if (character.charCodeAt(0) < 0x20) {
        result += JSON.stringify(character).slice(1, -1);
        continue;
      }
      result += character;
    }
    return result;
  }

  // ChatGPT's chat view sometimes swaps the straight quotes around keys and strings for typographic
  // ones. The reply then holds no straight quote at all, so its typographic quotes are the
  // delimiters. Only quotes next to JSON punctuation are repaired first (a typographic quote in the
  // text itself stays as it was written); every double quote is the fallback.
  function repairsFor(value) {
    if (value.includes('"')) return [value];
    const structural = value.replace(/[\u201C\u201D\u201E\u201F]/g, (quote, offset, text) => {
      const before = text.slice(0, offset).trimEnd().at(-1) || '';
      const after = text.slice(offset + 1).trimStart()[0] || '';
      return /[{[:,]/.test(before) || /[}\]:,]/.test(after) ? '"' : quote;
    });
    return [structural, value.replace(/[\u201C\u201D\u201E\u201F]/g, '"')];
  }

  function repairUnnecessaryBackslashes(value) {
    let result = '';
    for (let index = 0; index < value.length; index += 1) {
      if (value[index] !== '\\') {
        result += value[index];
        continue;
      }
      const next = value[index + 1];
      if (next && /^[.*@#_[\]{}()|<>:;,!%+=-]$/.test(next)) {
        result += next;
        index += 1;
      } else {
        result += '\\';
      }
    }
    return result;
  }

  function repairHtmlEntities(value) {
    let repaired = value;
    for (let pass = 0; pass < 3; pass += 1) {
      const next = repaired
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/&#x([0-9a-f]+);/gi, (_match, hex) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&#([0-9]+);/g, (_match, number) => String.fromCodePoint(parseInt(number, 10)));
      if (next === repaired) break;
      repaired = next;
    }
    return repaired;
  }

  function parseObject(value) {
    const htmlRepaired = repairHtmlEntities(value);
    try { return JSON.parse(htmlRepaired); } catch { /* try the repairs below */ }
    for (const repaired of repairsFor(value)) {
      const escaped = escapeControlsInStrings(repaired);
      const punctuationRepaired = repairUnnecessaryBackslashes(escaped);
      const htmlRepaired = repairHtmlEntities(punctuationRepaired);
      for (const candidate of [htmlRepaired, escaped, punctuationRepaired]) {
        try { return JSON.parse(candidate); } catch { /* try the trailing-comma repair */ }
        try { return JSON.parse(candidate.replace(/,\s*([}\]])/g, '$1')); } catch { /* next repair */ }
      }
    }
    return null;
  }

  // Every complete {...} object in the text (outermost only), respecting strings and escapes.
  // The answer may be JSON in a fence, followed by commentary, or split into two objects.
  function jsonObjectsIn(text) {
    const objects = [];
    for (let start = 0; start < text.length; start += 1) {
      if (text[start] !== '{') continue;
      let depth = 0;
      let inString = false;
      let escaped = false;
      for (let index = start; index < text.length; index += 1) {
        const character = text[index];
        if (inString) {
          if (escaped) escaped = false;
          else if (character === '\\') escaped = true;
          else if (character === '"') inString = false;
          continue;
        }
        if (character === '"') inString = true;
        else if (character === '{') depth += 1;
        else if (character === '}') {
          depth -= 1;
          if (depth === 0) {
            objects.push(text.slice(start, index + 1));
            start = index;
            break;
          }
        }
      }
    }
    return objects;
  }

  // The real text an object holds. An answer may echo the empty output shape (or a short example)
  // before the documents; the fullest object is the answer, not the longest one.
  function textWeight(value) {
    if (typeof value === 'string') return value.trim().length;
    if (Array.isArray(value)) return value.reduce((total, item) => total + textWeight(item), 0);
    if (isRecord(value)) return Object.values(value).reduce((total, item) => total + textWeight(item), 0);
    return 0;
  }

  function resumeV2ShapeScore(value) {
    if (!isRecord(value)) return 0;
    const required = ['targetCompany', 'applyJobTitle', 'name', 'title', 'contact', 'summary', 'skills', 'experience', 'education'];
    if ('candidate' in value || 'sections' in value) return -100;
    return required.every((key) => key in value) ? 100 : required.filter((key) => key in value).length;
  }

  function fullest(left, right) {
    const leftScore = resumeV2ShapeScore(left);
    const rightScore = resumeV2ShapeScore(right);
    if (rightScore !== leftScore) return rightScore > leftScore ? right : left;
    return textWeight(right) > textWeight(left) ? right : left;
  }

  // The extension's parser must find the document package the server expects (resume and
  // coverLetter) wherever ChatGPT placed it: inside a fence, after commentary, or in two blocks.
  function extractJsonObject(text) {
    const source = stripInvisible(text).trim();
    if (!source) return null;
    const candidates = [];
    for (const match of source.matchAll(/```[a-z0-9_-]*\s*([\s\S]*?)```/gi)) {
      candidates.push(match[1].trim());
    }
    candidates.push(source);
    const braceStart = source.indexOf('{');
    if (braceStart >= 0) candidates.push(source.slice(braceStart));
    const packages = [];
    const parts = { resume: null, coverLetter: null };
    // The job the answer names (its root jobId, checked by QTS when the answer is saved).
    let jobId = null;
    for (const candidate of candidates) {
      for (const piece of jsonObjectsIn(candidate)) {
        const parsed = parseObject(piece);
        if (!isRecord(parsed)) continue;
        const documents = isRecord(parsed.documents)
          && isRecord(parsed.documents.resume) && isRecord(parsed.documents.coverLetter)
          ? parsed.documents
          : parsed;
        const named = [parsed.jobId, documents.jobId].find((value) => typeof value === 'string');
        if (jobId === null && named !== undefined) jobId = named;
        // The fullest résumé and cover letter are kept, even when they arrive in different blocks:
        // a brief echo before the answer never replaces it, and a block that holds only one of
        // them still completes the other.
        if (isRecord(documents.resume)) {
          parts.resume = parts.resume ? fullest(parts.resume, documents.resume) : documents.resume;
        }
        if (isRecord(documents.coverLetter)) {
          parts.coverLetter = parts.coverLetter ? fullest(parts.coverLetter, documents.coverLetter) : documents.coverLetter;
        }
        if (isRecord(documents.resume) && isRecord(documents.coverLetter)) {
          packages.push({ resume: documents.resume, coverLetter: documents.coverLetter });
        }
      }
    }
    // The fullest résumé and cover letter found are a package too, even when no block held both.
    if (parts.resume && parts.coverLetter) {
      packages.push({ resume: parts.resume, coverLetter: parts.coverLetter });
    }
    if (!packages.length) return null;
    packages.sort((left, right) => {
      const leftScore = resumeV2ShapeScore(left.resume);
      const rightScore = resumeV2ShapeScore(right.resume);
      if (rightScore !== leftScore) return rightScore - leftScore;
      return textWeight(right.resume) + textWeight(right.coverLetter)
        - (textWeight(left.resume) + textWeight(left.coverLetter))
        || JSON.stringify(right).length - JSON.stringify(left).length;
    });
    return jobId === null ? packages[0] : { jobId, ...packages[0] };
  }

  global.__qtsGenerationChatGpt = {
    generationContractIssue,
    buildTaskMarker,
    buildTaskPrompt,
    extractJsonObject,
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
