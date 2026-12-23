/**
 * Salary extraction, ported from `extractSalary`/`salaryDebug` in
 * `autofill/matchlib.js` of the Brian's Job Search Chrome extension.
 *
 * That implementation was already tuned against real ATS pages, and it is
 * deliberately conservative: it returns something only when the text clearly
 * looks like pay. A wrong salary is worse than no salary, so a miss is the
 * preferred failure.
 */

/**
 * Currency codes an employer writes beside the figures.
 *
 * The list used to stop at six, which is a list of the places pay is quoted in
 * English. Half the postings that state pay without a symbol are European:
 * AirHelp writes "16,500 - 22,500 PLN gross/month" and OBDeleven "3600 - 6000
 * EUR/Month", and both were reported as bare numbers that read as dollars.
 */
const CURRENCY_CODES = [
  "USD",
  "CAD",
  "AUD",
  "NZD",
  "EUR",
  "GBP",
  "CHF",
  "SEK",
  "NOK",
  "DKK",
  "ISK",
  "PLN",
  "CZK",
  "HUF",
  "RON",
  "BGN",
  "UAH",
  "RSD",
  "TRY",
  "ILS",
  "AED",
  "SAR",
  "INR",
  "PKR",
  "LKR",
  "SGD",
  "MYR",
  "THB",
  "IDR",
  "PHP",
  "VND",
  "HKD",
  "TWD",
  "JPY",
  "KRW",
  "CNY",
  "ZAR",
  "NGN",
  "KES",
  "EGP",
  "MAD",
  "BRL",
  "MXN",
  "ARS",
  "CLP",
  "COP",
  "PEN",
  "UYU",
  "DOP",
  "CRC",
  "GTQ",
];
const CURRENCY_CODES_ALT = CURRENCY_CODES.join("|");

/** Currency symbols and codes seen on ATS postings. */
// Codes carry word boundaries, or "years 6-8" reads as ARS 6-8; symbols need none.
// A code written against the dollar sign ("COP$12,000,000", "MX$70,000", "R$8.000") names a currency that is not dollars, so it stays with the figure.
const CURRENCY = `\\b(?:COP|MX|MXN|R|CA|AU|NZ|HK|SG|S|NT|CL|CLP|AR|ARS)\\$|\\$|US\\$|C\\$|A\\$|€|£|¥|₹|\\b(?:${CURRENCY_CODES_ALT})\\b`;

/** 120,000 · 120000 · 120k · 120.5 — the shapes pay is written in; a group cut short ("$122,86", an employer's typo) is kept whole, so the figure is never read as $122. */
const NUMBER =
  "\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?(?![\\d,])|\\d{1,3}(?:,\\d{3})*,\\d{1,2}(?![\\d,])|\\d{2,3}(?:\\.\\d+)?\\s?[kK]|\\d{4,7}(?:\\.\\d+)?|\\d{1,3}(?:\\.\\d+)?";

/** An optional trailing period: /yr, per hour, /month … */
const PER = "(?:\\s*(?:\\/|per\\s+)\\s*(?:yr|year|annum|hr|hour|month|mo|week|wk))?";

const SALARY_RE = new RegExp(
  `(?:${CURRENCY})\\s?(${NUMBER})` + `(?:\\s?(?:-|–|—|to)\\s?(?:${CURRENCY})?\\s?(${NUMBER}))?${PER}`,
  "i",
);

const CURRENCY_FIGURE = /(?:\$|US\$|USD|CAD|AUD|C\$|A\$|€|EUR|£|GBP)\s?\d/gi;

/**
 * Wording that means the figures next to it are pay.
 *
 * Plenty of postings state a range with no currency mark at all — "Annual Base
 * Salary Range of 100k-110k". Without a currency symbol the only thing
 * separating that from a headcount, a funding round or a date range is the
 * words around it, so those words become the requirement.
 */
const PAY_CONTEXT =
  /\b(?:salary|salaries|compensation|pay\s+range|pay\s+rate|base\s+pay|rate\s+of\s+pay|hourly\s+rate|remuneration|earn(?:s|ing|ings)?)\b/gi;

/** How far after the pay wording a figure can sit and still be that figure. */
const CONTEXT_WINDOW = 120;

/**
 * Retirement plans and tax-code sections read exactly like a salary in `k`
 * notation — "401k" is a number followed by k. They are never pay.
 */
const NOT_PAY = /\b(?:401\s?k|403\s?b|457\s?b|409\s?a|125)\b/gi;

/** A range with no currency mark: "100k-110k", "100,000 - 110,000". */
const UNCURRENCIED_RANGE = new RegExp(`(${NUMBER})\\s?(?:-|–|—|to)\\s?(${NUMBER})${PER}`, "i");

/** A lone small number is a fee or a count, not a salary — unless it says k or per-hour. */
function bigEnough(value: string | undefined): boolean {
  if (!value) return false;
  if (/[kK]/.test(value)) return true;
  return parseFloat(value.replace(/,/g, "")) >= 1000;
}

/**
 * The most salary-like currency figure in the text, not merely the first.
 *
 * Taking the first one is wrong often enough to matter: Webflow's posting opens
 * with a "$6,000/year" equity line and states the real "$212,000-255,000" base
 * range further down, so first-match reported six thousand dollars for a
 * quarter-million-dollar job. A wrong salary is worse than no salary, and a
 * wrong one that looks precise is worst of all.
 *
 * Ranges win over lone figures, and among ranges the largest sum wins — pay is
 * the biggest money on a job page, above equity refreshes, bonuses and fees.
 */
function bestCurrencyMatch(normalized: string): RegExpMatchArray | null {
  const all = [...normalized.matchAll(new RegExp(SALARY_RE.source, "gi"))];
  if (!all.length) return null;

  let best: RegExpMatchArray | null = null;
  let bestScore = -1;
  for (const candidate of all) {
    const isRange = Boolean(candidate[2]);
    const hasPer = /(?:\/|per\s)/i.test(candidate[0]);
    // Reject weak candidates before ranking them. Otherwise a large budget can
    // win the ranking, fail the context check later, and hide a smaller genuine
    // salary elsewhere in the same description.
    if (!isRange && !hasPer && (!bigEnough(candidate[1]) || !hasPayContext(normalized, candidate.index))) {
      continue;
    }
    // A stipend, allowance or bonus is money the job pays, but it is not the salary.
    if (isBenefitFigure(normalized, candidate.index, candidate[0].length)) {
      continue;
    }
    const low = parseFloat(String(candidate[1] ?? "").replace(/[,kK]/g, "")) || 0;
    const magnitude = /[kK]/.test(candidate[1] ?? "") ? low * 1000 : low;
    // A range is far stronger evidence than a lone figure, so it outranks any
    // single number regardless of size.
    const score = (isRange ? 1e12 : 0) + magnitude;
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return best;
}

/** Words that make a figure a perk or bonus rather than base pay. */
const BENEFIT =
  /\b(?:allowances?|stipends?|reimburse(?:ment|ments|d)?|budgets?|bonus(?:es)?|sign(?:ing|-on)|relocation|referral|equity|stock|rsus?|tuition|gym|home\s+office|per\s+diem|perks?|401\s?k|vouchers?|courses?|conferences?|certifications?|learning|wellness|well-?being|fitness|childcare|contribut(?:e|es|ed|ing|ion|ions)|subsid(?:y|ies|ise|ised|ize|ized))\b/gi;

/** Whether a perk word sits between the figure and the nearest pay word before it, or names the figure right after it. */
function isBenefitFigure(normalized: string, index: number | undefined, length: number): boolean {
  if (index === undefined) return false;
  // Only the figure's own sentence: "Referral bonus $500. Pay is $35 - 42/hr" names the bonus in the sentence before.
  const window = normalized.slice(Math.max(0, index - 60), index);
  const boundary = Math.max(...[...window.matchAll(/[.;!?•|]\s|\s[-–•*]\s/g)].map((m) => m.index + m[0].length), 0);
  const before = window.slice(boundary);
  let lastPay = -1;
  PAY_CONTEXT.lastIndex = 0;
  for (let m = PAY_CONTEXT.exec(before); m; m = PAY_CONTEXT.exec(before)) lastPay = m.index + m[0].length;
  PAY_CONTEXT.lastIndex = 0;
  BENEFIT.lastIndex = 0;
  const beforeHit = BENEFIT.test(before.slice(lastPay < 0 ? 0 : lastPay));
  BENEFIT.lastIndex = 0;
  // A colon is kept, because a benefit word followed by one is a heading ("$30-50/hour Perks: …"), not the figure's own noun.
  const after = normalized.slice(index + length, index + length + 40).split(/[.;•|,(]/)[0];
  // Right after the figure, a benefit word makes it one; a range is pay even with a bonus named after it ("$84,640 - $105,800 Target Bonus"), unless the bonus is a referral or signing one.
  const range = (normalized.slice(index, index + length).match(/\d[\d,.]*/g) ?? []).length >= 2;
  const nextWord = range
    ? /^\s*(?:annual\s+|yearly\s+|monthly\s+|one-time\s+)?(?:allowances?|stipends?|budgets?|reimbursement|credits?|vouchers?|(?:company\s+|employer\s+)?contributions?|subsid(?:y|ies)|memberships?|perks?|towards?|to\s+your|(?:referral|signing|sign-on|relocation|retention|spot)\s+bonus(?:es)?)\b(?!\s*:)/i
    : /^\s*(?:annual\s+|yearly\s+|monthly\s+|one-time\s+)?(?:allowances?|stipends?|bonus(?:es)?|budgets?|reimbursement|credits?|vouchers?|grants?|sign(?:ing|-on)|(?:company\s+|employer\s+)?contributions?|subsid(?:y|ies)|memberships?|perks?|towards?|to\s+your)\b(?!\s*:)/i;
  // Up to two words may name a perk first ("€60/month Lifestyle allowance", "$50/month gym membership"), but never a pay word, and never before a bonus.
  const namedPerk =
    /^\s*(?:(?!(?:per|a|an|and|or|plus|base|salary|pay|annually|yearly|hourly|year|hour|month|ote|gross|net|total|range|depending|doe|usd|eur|gbp|cad|aud|target|bonus)\b)[a-z][a-z-]*\s+){1,2}(?:allowances?|stipends?|subsid(?:y|ies)|memberships?|perks?|vouchers?|reimbursement)\b(?!\s*:)/i;
  // A figure spent on something is a perk: "$75 per month for wellness", "$500 toward your home office".
  const spentOn =
    /^\s*(?:(?:per|a|each)\s+(?:month|year|week)\s+)?(?:for|towards?)\s+(?:your\s+|a\s+|the\s+)?(?:wellness|well-being|wellbeing|phone|mobile|cell|internet|gym|fitness|learning|education|training|books|home\s+office|office|equipment|commut\w*|transport\w*|travel|meals?|lunch|food|childcare|health|co-?working)\b/i;
  const afterHit = nextWord.test(after) || namedPerk.test(after) || spentOn.test(after);
  return beforeHit || afterHit;
}

/** Returns the pay text found, or "" when nothing convincing is present. */
export function extractSalary(text: string | null | undefined): string {
  if (!text) return "";
  const normalized = String(text).replace(/\s+/g, " ");
  const match = bestCurrencyMatch(normalized);
  // No currency mark anywhere is not the same as no pay stated: fall back to the
  // stricter wording-led path before giving up.
  if (!match) return extractUncurrenciedSalary(normalized);

  const whole = match[0].trim();
  const isRange = Boolean(match[2]);
  const hasPer = /(\/|per\s)/i.test(whole);
  if (!isRange && !hasPer && !bigEnough(match[1])) return "";
  // A lone figure was held to nothing but its own size, so any big number
  // wearing a currency mark became the salary. Adient's automation engineer
  // came back at $500,000 off "leading automation capital projects valued at
  // $500,000 or more" — a requirement, not pay. A range or a per-unit figure
  // ("$45/hour") states its own shape; a bare amount does not, so it has to
  // earn the reading the same way an uncurrencied one does, from the wording
  // around it. Budgets, contract values, revenue targets and fees all outsize
  // a salary on a job page, so size is the one thing that cannot settle this.
  if (!isRange && !hasPer && !hasPayContext(normalized, match.index)) return "";

  return withTrailingCurrency(whole.replace(/\s+/g, " "), normalized);
}

/**
 * Whether pay wording sits close enough before a figure to be about it.
 *
 * Same window and same vocabulary the uncurrencied path uses, so both paths
 * agree on what counts as the text calling a number pay.
 */
function hasPayContext(normalized: string, index: number | undefined): boolean {
  if (index === undefined) return false;
  const before = normalized.slice(Math.max(0, index - CONTEXT_WINDOW), index);
  PAY_CONTEXT.lastIndex = 0;
  const found = PAY_CONTEXT.test(before);
  PAY_CONTEXT.lastIndex = 0;
  return found;
}

/**
 * Keeps a currency code that follows the figures rather than preceding them.
 *
 * The match itself only ever starts at a currency mark, so "$158,200 to
 * $217,600 CAD" comes back as a bare dollar range and reads as US pay. A
 * Canadian salary reported in the wrong currency is worse than one reported
 * with no currency at all, and this shape is common wherever an employer writes
 * the amount the way a person would.
 *
 * Only applied when the code sits immediately after the matched figures, so a
 * currency named elsewhere in a long description cannot be attached to them.
 */
function withTrailingCurrency(matched: string, source: string): string {
  // Only an explicit code counts as already-named. A "$" does not: "$158,200
  // to $217,600 CAD" is the whole reason this function exists, and treating the
  // dollar sign as an answer would report Canadian pay as American.
  const anyCode = new RegExp(`\\b(${CURRENCY_CODES_ALT})\\b`, "i");
  if (anyCode.test(matched)) return matched;
  const index = source.indexOf(matched);
  if (index < 0) return matched;
  // Room for a symbol or a three-letter code, and nothing else: the code has to
  // sit against the figures, or a currency named elsewhere on a long page would
  // be attached to a number it has nothing to do with.
  const after = source.slice(index + matched.length, index + matched.length + 6);
  const code = after.match(new RegExp(`^\\s*(${CURRENCY_CODES_ALT})\\b`, "i"));
  if (code) return `${matched} ${code[1].toUpperCase()}`;
  const symbol = after.match(/^\s*([€£¥₹])/);
  return symbol ? `${matched} ${symbol[1]}` : matched;
}

/**
 * Pay stated without a currency mark — "Annual Base Salary Range of 100k-110k".
 *
 * Held to a deliberately higher bar than the currency path, because without a
 * currency symbol the text itself is the only evidence. All three must hold:
 *
 * 1. Explicit pay wording within `CONTEXT_WINDOW` characters before the figures.
 * 2. A *range*. A lone uncurrencied number is never taken as pay — far too much
 *    on a job page is a single number near the word "compensation".
 * 3. Both ends pay-sized, which throws out "5-10 years" and "10-15 people".
 *
 * Retirement plans are stripped first, so "401k" cannot be read as 401 thousand.
 */
function extractUncurrenciedSalary(normalized: string): string {
  const cleaned = normalized.replace(NOT_PAY, " ");

  PAY_CONTEXT.lastIndex = 0;
  for (let context = PAY_CONTEXT.exec(cleaned); context; context = PAY_CONTEXT.exec(cleaned)) {
    const from = context.index + context[0].length;
    const window = cleaned.slice(from, from + CONTEXT_WINDOW);
    const match = window.match(UNCURRENCIED_RANGE);
    if (!match) continue;
    // A percentage is a bonus or an equity band, never the pay itself.
    if (new RegExp(`${escapeForRegExp(match[0])}\\s*%`).test(window)) continue;
    if (!bigEnough(match[1]) || !bigEnough(match[2])) continue;
    PAY_CONTEXT.lastIndex = 0;
    // The trailing code was only ever looked for on the symbol path — which is
    // the one path that already had a currency. Here is where it was needed.
    return withTrailingCurrency(match[0].trim().replace(/\s+/g, " "), normalized);
  }
  return "";
}

function escapeForRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
