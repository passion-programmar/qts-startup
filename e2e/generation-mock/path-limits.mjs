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
const OUT = path.join(HERE, "output", `path-limits_${Date.now()}`);
const profile = path.join(HERE, "chrome-profile-limits");
fs.rmSync(profile, { recursive: true, force: true });
fs.mkdirSync(path.join(profile, "Default"), { recursive: true });
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(profile, "Default", "Preferences"), JSON.stringify({ download: { default_directory: OUT.replaceAll("/", "\\"), prompt_for_download: false } }));

const a = (n) => "A".repeat(n);
const cases = {
  "folder 100": `QTS_Resume/M/C/${a(100)}/x.pdf`,
  "folder 200": `QTS_Resume/M/C/${a(200)}/x.pdf`,
  "folder 240": `QTS_Resume/M/C/${a(240)}/x.pdf`,
  "folder 255": `QTS_Resume/M/C/${a(255)}/x.pdf`,
  "folder 256": `QTS_Resume/M/C/${a(256)}/x.pdf`,
  "file 200": `QTS_Resume/M/C/F/${a(196)}.pdf`,
  "whole path rel 150": `QTS_Resume/M/C/${a(150 - 22)}/x.pdf`,
  "whole path rel 180": `QTS_Resume/M/C/${a(180 - 22)}/x.pdf`,
  "whole path rel 200": `QTS_Resume/M/C/${a(200 - 22)}/x.pdf`,
  "whole path rel 220": `QTS_Resume/M/C/${a(220 - 22)}/x.pdf`,
  "whole path rel 240": `QTS_Resume/M/C/${a(240 - 22)}/x.pdf`,
  "two long folders 120+120": `QTS_Resume/M/${a(120)}/${a(120)}/x.pdf`,
  "tilde percent hash": "QTS_Resume/M/C/100% Remote ~ Dev #1 [Contract]_Foo & Bar, LLC/x.pdf",
  "emoji + CJK": "QTS_Resume/M/C/Frontend Engineer 🚀_株式会社テスト/x.pdf",
  "accents": "QTS_Resume/M/José María Núñez-García/Ingeniero Sénior_Telefónica/José María Núñez-García.pdf",
  "apostrophe": "QTS_Resume/M/Seán O'Brien/x/Seán O'Brien.pdf",
  "reserved CON folder": "QTS_Resume/M/C/CON/x.pdf",
  "reserved CON file": "QTS_Resume/M/C/F/CON.pdf",
  "reserved con_x folder": "QTS_Resume/M/C/2026_QA Engineer_CON/x.pdf",
  "leading dot folder": "QTS_Resume/M/C/.NET Corp/x.pdf",
  "leading space folder": "QTS_Resume/M/C/ Lead/x.pdf",
  "trailing dot folder": "QTS_Resume/M/C/Acme Inc./x.pdf",
  "nbsp": "QTS_Resume/M/C/Senior\u00A0Engineer/x.pdf",
  "zero width": "QTS_Resume/M/C/Senior\u200BEngineer/x.pdf",
  "bidi RLO": "QTS_Resume/M/C/Senior\u202EEngineer/x.pdf",
  "tab": "QTS_Resume/M/C/Senior\tEngineer/x.pdf",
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
  fs.writeFileSync(path.join(OUT, "path-limits.json"), JSON.stringify({ downloadFolder: OUT, results }, null, 2));
} finally {
  await browser.close();
  fs.rmSync(profile, { recursive: true, force: true });
}
