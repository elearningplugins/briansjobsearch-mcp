/**
 * Salary extraction, ported from `extractSalary`/`salaryDebug` in
 * `autofill/matchlib.js` of the Brian's Job Search Chrome extension.
 *
 * That implementation was already tuned against real ATS pages, and it is
 * deliberately conservative: it returns something only when the text clearly
 * looks like pay. A wrong salary is worse than no salary, so a miss is the
 * preferred failure.
 */

/** Currency symbols and codes seen on ATS postings. */
const CURRENCY = "\\$|US\\$|USD|CAD|AUD|C\\$|A\\$|€|EUR|£|GBP";

/** 120,000 · 120000 · 120k · 120.5 — the shapes pay is written in. */
const NUMBER = "\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d{2,3}(?:\\.\\d+)?\\s?[kK]|\\d{4,7}(?:\\.\\d+)?|\\d{1,3}(?:\\.\\d+)?";

/** An optional trailing period: /yr, per hour, /month … */
const PER = "(?:\\s*(?:\\/|per\\s+)\\s*(?:yr|year|annum|hr|hour|month|mo|week|wk))?";

const SALARY_RE = new RegExp(
  `(?:${CURRENCY})\\s?(${NUMBER})` +
    `(?:\\s?(?:-|–|—|to)\\s?(?:${CURRENCY})?\\s?(${NUMBER}))?${PER}`,
  "i",
);

const CURRENCY_FIGURE = /(?:\$|US\$|USD|CAD|AUD|C\$|A\$|€|EUR|£|GBP)\s?\d/gi;

/** A lone small number is a fee or a count, not a salary — unless it says k or per-hour. */
function bigEnough(value: string | undefined): boolean {
  if (!value) return false;
  if (/[kK]/.test(value)) return true;
  return parseFloat(value.replace(/,/g, "")) >= 1000;
}

/** Returns the pay text found, or "" when nothing convincing is present. */
export function extractSalary(text: string | null | undefined): string {
  if (!text) return "";
  const normalized = String(text).replace(/\s+/g, " ");
  const match = normalized.match(SALARY_RE);
  if (!match) return "";

  const whole = match[0].trim();
  const isRange = Boolean(match[2]);
  const hasPer = /(\/|per\s)/i.test(whole);
  if (!isRange && !hasPer && !bigEnough(match[1])) return "";

  return whole.replace(/\s+/g, " ");
}

export interface SalaryDiagnosis {
  status: "found" | "currency_present_unparsed" | "no_currency_on_page";
  value: string;
  currencyHits: number;
  /** Surrounding text of the first currency figure, when parsing failed. */
  sample: string;
}

/**
 * Extraction plus why it failed — "there was money on the page but I could not
 * read it" is a very different problem from "this posting states no salary",
 * and only the first one is a bug worth chasing.
 */
export function diagnoseSalary(text: string | null | undefined): SalaryDiagnosis {
  const value = extractSalary(text);
  const normalized = String(text ?? "").replace(/\s+/g, " ");
  const hits = normalized.match(CURRENCY_FIGURE);
  const currencyHits = hits ? hits.length : 0;

  let sample = "";
  if (!value && currencyHits) {
    const index = normalized.search(CURRENCY_FIGURE);
    if (index >= 0) sample = normalized.slice(Math.max(0, index - 30), index + 60).trim();
  }

  return {
    status: value ? "found" : currencyHits ? "currency_present_unparsed" : "no_currency_on_page",
    value,
    currencyHits,
    sample: sample.slice(0, 120),
  };
}
