// Local redaction. Runs entirely in the browser; nothing here talks to a network.
//
// Two layers feed one placeholder map:
//   1. Patterns that never need a model: emails, phone numbers, long ID numbers, dates of birth.
//   2. Spans the on-device model flagged (names, addresses, clinic names, record numbers).
// The cloud only ever receives text with placeholders such as [NAME_1].

export type PiiKind = "NAME" | "PHONE" | "EMAIL" | "ID" | "ADDRESS" | "DATE_OF_BIRTH" | "OTHER";

export interface Redaction {
  placeholder: string;
  original: string;
  kind: PiiKind;
}

export interface RedactionResult {
  text: string;
  redactions: Redaction[];
}

const PATTERNS: Array<[PiiKind, RegExp]> = [
  ["EMAIL", /[\w.+-]+@[\w-]+\.[\w.-]+/g],
  ["DATE_OF_BIRTH", /\b(?:DOB|D\.O\.B\.?|born(?: on)?|date of birth)[:\s]*\d{1,4}[\/.-]\d{1,2}[\/.-]\d{1,4}/gi],
  ["PHONE", /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?)?\d{3,4}[\s.-]\d{3,4}(?:[\s.-]\d{2,4})?/g],
  ["ID", /\b(?:MRN|ID|SSN|NHS|insurance|policy|member)(?:\s*(?:no\.?|number|#))?[:\s#]*[A-Z0-9-]{5,}\b/gi],
  ["ID", /\b\d{3}-\d{2}-\d{4}\b/g],
  ["ID", /\b\d{9,}\b/g],
];

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function redact(input: string, flagged: Array<{ text: string; kind: PiiKind }> = []): RedactionResult {
  const redactions: Redaction[] = [];
  const counters = new Map<PiiKind, number>();
  const byOriginal = new Map<string, string>();

  const placeholderFor = (original: string, kind: PiiKind): string => {
    const key = original.trim().toLowerCase();
    const existing = byOriginal.get(key);
    if (existing) return existing;
    const n = (counters.get(kind) ?? 0) + 1;
    counters.set(kind, n);
    const placeholder = `[${kind}_${n}]`;
    byOriginal.set(key, placeholder);
    redactions.push({ placeholder, original: original.trim(), kind });
    return placeholder;
  };

  let text = input;
  for (const [kind, re] of PATTERNS) {
    text = text.replace(re, (m) => placeholderFor(m, kind));
  }

  // Longest spans first so "Mary Ann Lee" is replaced before "Mary".
  const spans = flagged
    .map((f) => ({ ...f, text: f.text.trim() }))
    .filter((f) => f.text.length >= 2 && !/^\[[A-Z_]+_\d+\]$/.test(f.text))
    .sort((a, b) => b.text.length - a.text.length);
  for (const span of spans) {
    const re = new RegExp(`(?<![\\w\\[])${escapeRegExp(span.text)}(?![\\w\\]])`, "gi");
    text = text.replace(re, (m) => placeholderFor(m, span.kind));
  }

  return { text, redactions };
}

/** Swap placeholders back to the originals. Runs on the device after the cloud answers. */
export function rehydrate(text: string, redactions: Redaction[]): string {
  let out = text;
  for (const r of redactions) {
    out = out.split(r.placeholder).join(r.original);
  }
  return out;
}

/** Placeholders a cloud answer mentions that we never issued: a sign the model invented one. */
export function unknownPlaceholders(text: string, redactions: Redaction[]): string[] {
  const issued = new Set(redactions.map((r) => r.placeholder));
  return [...new Set(text.match(/\[[A-Z_]+_\d+\]/g) ?? [])].filter((p) => !issued.has(p));
}
