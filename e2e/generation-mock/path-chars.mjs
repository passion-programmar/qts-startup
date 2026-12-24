/* eslint-disable */
// Which download paths Chrome saves by itself (chrome.downloads, saveAs: false) and which it refuses.
// Headless Chrome, the real extension, its own test download folder. Run: node e2e/generation-mock/path-limits.mjs
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const REPO = "C:/Users/King/Documents/@MSK/@bot/qts-startup";
const HERE = `${REPO}/e2e/generation-mock`;
const require = createRequire(`${REPO}/package.json`);
const puppeteer = require("puppeteer-core");
const OUT = path.join(HERE, "output", `path-chars_${Date.now()}`);
const profile = path.join(HERE, "chrome-profile-chars");
fs.rmSync(profile, { recursive: true, force: true });
fs.mkdirSync(path.join(profile, "Default"), { recursive: true });
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(profile, "Default", "Preferences"), JSON.stringify({ download: { default_directory: OUT.replaceAll("/", "\\"), prompt_for_download: false } }));

const a = (n) => "A".repeat(n);
const cases = {
  "ch 0 U+007E": "QTS_Resume/M/C/A~B/x.pdf",
  "ch 1 U+0021": "QTS_Resume/M/C/A!B/x.pdf",
  "ch 2 U+0040": "QTS_Resume/M/C/A@B/x.pdf",
  "ch 3 U+0023": "QTS_Resume/M/C/A#B/x.pdf",
  "ch 4 U+0024": "QTS_Resume/M/C/A$B/x.pdf",
  "ch 5 U+0025": "QTS_Resume/M/C/A%B/x.pdf",
  "ch 6 U+005E": "QTS_Resume/M/C/A^B/x.pdf",
  "ch 7 U+0026": "QTS_Resume/M/C/A&B/x.pdf",
  "ch 8 U+0028": "QTS_Resume/M/C/A(B/x.pdf",
  "ch 9 U+0029": "QTS_Resume/M/C/A)B/x.pdf",
  "ch 10 U+002D": "QTS_Resume/M/C/A-B/x.pdf",
  "ch 11 U+005F": "QTS_Resume/M/C/A_B/x.pdf",
  "ch 12 U+003D": "QTS_Resume/M/C/A=B/x.pdf",
  "ch 13 U+002B": "QTS_Resume/M/C/A+B/x.pdf",
  "ch 14 U+005B": "QTS_Resume/M/C/A[B/x.pdf",
  "ch 15 U+005D": "QTS_Resume/M/C/A]B/x.pdf",
  "ch 16 U+007B": "QTS_Resume/M/C/A{B/x.pdf",
  "ch 17 U+007D": "QTS_Resume/M/C/A}B/x.pdf",
  "ch 18 U+003B": "QTS_Resume/M/C/A;B/x.pdf",
  "ch 19 U+002C": "QTS_Resume/M/C/A,B/x.pdf",
  "ch 20 U+0060": "QTS_Resume/M/C/A`B/x.pdf",
  "ch 21 U+0027": "QTS_Resume/M/C/A'B/x.pdf",
  "ch 22 U+00A0": "QTS_Resume/M/C/A B/x.pdf",
  "ch 23 U+2009": "QTS_Resume/M/C/A B/x.pdf",
  "ch 24 U+3000": "QTS_Resume/M/C/A　B/x.pdf",
  "ch 25 U+200E": "QTS_Resume/M/C/A‎B/x.pdf",
  "ch 26 U+200F": "QTS_Resume/M/C/A‏B/x.pdf",
  "ch 27 U+2028": "QTS_Resume/M/C/A B/x.pdf",
  "ch 28 U+FEFF": "QTS_Resume/M/C/A﻿B/x.pdf",
  "ch 29 U+00AD": "QTS_Resume/M/C/A­B/x.pdf",
  "ch 30 U+2066": "QTS_Resume/M/C/A⁦B/x.pdf",
  "ch 31 U+FE0F": "QTS_Resume/M/C/A️B/x.pdf",
  "ch 32 U+00E9": "QTS_Resume/M/C/AéB/x.pdf",
  "ch 33 U+00DF": "QTS_Resume/M/C/AßB/x.pdf",
  "ch 34 U+1F680": "QTS_Resume/M/C/A🚀B/x.pdf",
  "ch 35 U+2014": "QTS_Resume/M/C/A—B/x.pdf",
  "ch 36 U+2013": "QTS_Resume/M/C/A–B/x.pdf",
  "ch 37 U+2019": "QTS_Resume/M/C/A’B/x.pdf",
  "ch 38 U+201C": "QTS_Resume/M/C/A“B/x.pdf",
  "ch 39 U+2026": "QTS_Resume/M/C/A…B/x.pdf",
  "ch 40 U+2022": "QTS_Resume/M/C/A•B/x.pdf",
  "ch 41 U+2122": "QTS_Resume/M/C/A™B/x.pdf",
  "ch 42 U+00A9": "QTS_Resume/M/C/A©B/x.pdf",
  "ch 43 U+2116": "QTS_Resume/M/C/A№B/x.pdf",
  "ch 44 U+20AC": "QTS_Resume/M/C/A€B/x.pdf",
  "rel 190 (abs ~2xx)": `QTS_Resume/M/C/${a(190 - 22)}/x.pdf`,
};

const browser = await puppeteer.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true, pipe: true, userDataDir: profile, enableExtensions: [path.join(REPO, "extension")], args: ["--no-first-run"] });
try {
  const target = await browser.waitForTarget((t) => t.type() === "service_worker" && t.url().includes("service-worker.js"), { timeout: 30000 });
  const worker = await target.worker();
  const results = [];
  for (const [name, filename] of Object.entries(cases)) {
    const outcome = await worker.evaluate((filename) => new Promise((resolve) => {
      chrome.downloads.download({ url: "data:application/pdf;base64,JVBERi0xLjQKJSVFT0YK", filename, saveAs: false, conflictAction: "uniquify" }, (id) => {
        if (chrome.runtime.lastError || typeof id !== "number") { resolve({ started: false, error: chrome.runtime.lastError?.message }); return; }
        const started = Date.now();
        const poll = () => chrome.downloads.search({ id }, ([item]) => {
          if (item?.state === "complete") resolve({ state: "complete", saved: item.filename });
          else if (item?.state === "interrupted") resolve({ state: "interrupted", error: item.error, saved: item.filename });
          else if (Date.now() - started > 6000) { chrome.downloads.cancel(id, () => resolve({ state: "stuck (Save As dialog)", saved: item?.filename })); }
          else setTimeout(poll, 200);
        });
        poll();
      });
    }), filename);
    const saved = outcome.saved ? outcome.saved.replaceAll("\\", "/").split("/QTS_Resume/").pop() : "";
    const requested = filename.slice("QTS_Resume/".length);
    results.push({ name, absLength: outcome.saved?.length, ...outcome, renamed: outcome.state === "complete" && saved !== requested ? saved : undefined });
    console.log(`${name.padEnd(26)} ${String(outcome.state ?? outcome.error).padEnd(24)} ${outcome.saved ? `len ${outcome.saved.length}` : ""}${outcome.state === "complete" && saved !== requested ? `  RENAMED -> ${saved}` : ""}`);
  }
  fs.writeFileSync(path.join(OUT, "path-chars.json"), JSON.stringify({ downloadFolder: OUT, results }, null, 2));
} finally {
  await browser.close();
  fs.rmSync(profile, { recursive: true, force: true });
}
