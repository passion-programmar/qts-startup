// What a ChatGPT answer that failed the document check holds, in one line: the resume's own keys
// and its sections (V1) or its documents lists (V2) with their item counts. It goes into the
// message sent back to ChatGPT (so it can correct exactly that) and into the Manager's
// notification, since a failed run is not kept.

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

// New runs are V2: the résumé keeps these lists instead of resume.sections.
const VERSION_2_LISTS = ["skills", "experience", "education"] as const;

export function describeResumeShape(responseJson: unknown): string {
  const resume = isRecord(responseJson) ? responseJson.resume : null;
  if (!isRecord(resume)) return "Found: no resume object.";
  const keys = Object.keys(resume).slice(0, 15).join(", ") || "none";
  const sections = resume.sections;
  if (Array.isArray(sections)) {
    const listed = sections.slice(0, 12).map((section) => {
      if (!isRecord(section)) return "(not an object)";
      const name = String(section.id ?? section.title ?? "(no id)").slice(0, 40);
      const items = section.items;
      const itemKeys = Array.isArray(items) && isRecord(items[0]) ? Object.keys(items[0]).slice(0, 8).join("/") : "";
      const otherLists = Object.keys(section).filter((key) => key !== "items" && Array.isArray(section[key]));
      return `${name} (${Array.isArray(items) ? `${items.length} items${itemKeys ? `: ${itemKeys}` : ""}` : "no items list"}`
        + `${otherLists.length ? `; lists under ${otherLists.join(", ")}` : ""})`;
    });
    return `Found: resume keys ${keys}; sections: ${listed.join(", ") || "none"}.`;
  }
  if (isRecord(sections)) {
    return `Found: resume keys ${keys}; resume.sections is an object, not a list.`;
  }
  if (VERSION_2_LISTS.some((key) => key in resume)) {
    const listed = VERSION_2_LISTS.map((key) => {
      if (!(key in resume)) return `${key} missing`;
      const value = resume[key];
      return Array.isArray(value)
        ? `${key} ${value.length} item${value.length === 1 ? "" : "s"}`
        : `${key} is not a list`;
    });
    return `Found: resume keys ${keys}; ${listed.join(", ")}.`;
  }
  return `Found: resume keys ${keys}.`;
}
