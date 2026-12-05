// A candidate's free-text profile country ("Romania", "USA", "ro") as an ISO 3166 two-letter code,
// for the People list's flag (2026-12-05). Names come from Intl's English region names, plus the
// short forms people type. Unknown text gives null (the list then shows no flag).

const ALIASES: Record<string, string> = {
  usa: "US",
  "u.s.": "US",
  "u.s.a.": "US",
  america: "US",
  "united states of america": "US",
  uk: "GB",
  "u.k.": "GB",
  england: "GB",
  scotland: "GB",
  wales: "GB",
  britain: "GB",
  "great britain": "GB",
  "czech republic": "CZ",
  holland: "NL",
  "the netherlands": "NL",
  "republic of moldova": "MD",
  turkiye: "TR",
  "türkiye": "TR",
  "south korea": "KR",
  russia: "RU",
};

let namesToCodes: Map<string, string> | null = null;

function regionNames(): Map<string, string> {
  if (namesToCodes) return namesToCodes;
  const map = new Map<string, string>();
  const display = new Intl.DisplayNames(["en"], { type: "region" });
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  for (const first of letters) {
    for (const second of letters) {
      const code = first + second;
      let name: string | undefined;
      try {
        name = display.of(code);
      } catch {
        continue;
      }
      // Unknown codes come back as the code itself.
      // The first code for a name wins, and reserved or old codes are skipped ("UK" is also named
      // "United Kingdom"; it must stay GB).
      if (!name || name === code || !isCountryCode(code) || map.has(name.toLowerCase())) continue;
      map.set(name.toLowerCase(), code);
    }
  }
  namesToCodes = map;
  return map;
}

// Region codes Intl names that are not countries to pick (EU, UN, "Unknown region", old or
// special-area codes).
const NOT_COUNTRIES = new Set([
  "AA", "AC", "AN", "BU", "CP", "CQ", "CS", "DD", "DG", "DY", "EA", "EU", "EZ", "FX", "HV", "IC", "NH",
  "NT", "QO", "RH", "SU", "TA", "TP", "UK", "UN", "YD", "YU", "ZR", "ZZ",
]);

function isCountryCode(code: string): boolean {
  return !NOT_COUNTRIES.has(code) && !/^Q[M-Z]$/.test(code) && !(code.startsWith("X") && code !== "XK");
}

/** Every country to pick from, A–Z by English name (for the profile's Country picker). */
export function countryOptions(): { code: string; name: string }[] {
  const display = new Intl.DisplayNames(["en"], { type: "region" });
  const codes = new Set(regionNames().values());
  return [...codes]
    .map((code) => ({ code, name: display.of(code) ?? code }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function countryCodeOf(country: string | null | undefined): string | null {
  const text = country?.trim().toLowerCase().replace(/\s+/g, " ");
  if (!text) return null;
  if (ALIASES[text]) return ALIASES[text];
  const names = regionNames();
  if (/^[a-z]{2}$/.test(text)) {
    const code = text.toUpperCase();
    return [...names.values()].includes(code) ? code : null;
  }
  return names.get(text) ?? null;
}
