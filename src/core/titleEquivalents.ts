import { TITLE_WORDS } from "./titleWords.js";

/** One spelling for the many ways a job title is written, so a search and a posting compare like with like. Every phrase here was seen both spelled out and abbreviated in the site's own searches. */

/** A lookup table with no inherited keys, so a title word such as "constructor" is never read as one of Object's own properties. */
function withoutPrototype<T>(entries: Record<string, T>): Record<string, T> {
  return Object.assign(Object.create(null) as Record<string, T>, entries);
}

/** Spelled-out phrases and the token both sides are rewritten to; the longest phrases are matched first, so "chief information security officer" is never read as "cio". */
const PHRASES: Array<[string, string]> = [
  ["software development engineer in test", "sdet"],
  ["software design engineer in test", "sdet"],
  ["software engineer in test", "sdet"],
  ["software development engineering", "sde"],
  ["software development engineer", "sde"],
  ["site reliability engineering", "sre"],
  ["site reliability engineer", "sre"],
  ["sales development representative", "sdr"],
  ["business development representative", "bdr"],
  ["customer success manager", "csm"],
  ["product marketing manager", "pmm"],
  ["forward deployed engineer", "fde"],
  ["search engine optimization", "seo"],
  ["large language models", "llm"],
  ["large language model", "llm"],
  ["chief information security officer", "ciso"],
  ["chief information officer", "cio"],
  ["chief technology officer", "cto"],
  ["chief technical officer", "cto"],
  ["chief financial officer", "cfo"],
  ["chief marketing officer", "cmo"],
  ["chief operating officer", "coo"],
  ["chief executive officer", "ceo"],
  ["chief revenue officer", "cro"],
  ["chief product officer", "cpo"],
  ["human resources business partner", "hrbp"],
  ["human resource business partner", "hrbp"],
  ["hr business partner", "hrbp"],
  ["database administrator", "dba"],
  ["registered nurse", "rn"],
  ["nurse practitioner", "np"],
  ["licensed practical nurse", "lpn"],
  ["certified nursing assistant", "cna"],
  ["machine learning", "ml"],
  ["artificial intelligence", "ai"],
  ["generative ai", "genai"],
  ["gen ai", "genai"],
  ["quality assurance", "qa"],
  ["human resources", "hr"],
  ["human resource", "hr"],
  ["business intelligence", "bi"],
  ["user experience", "ux"],
  ["user interface", "ui"],
  ["information technology", "it"],
  ["vice president", "vp"],
  ["go to market", "gtm"],
  ["full stack", "fullstack"],
  ["front end", "frontend"],
  ["back end", "backend"],
  ["dev ops", "devops"],
  ["help desk", "helpdesk"],
  ["e commerce", "ecommerce"],
  ["accounts payable", "ap"],
  ["accounts receivable", "ar"],
  ["public relations", "pr"],
  ["business analyst", "ba"],
  ["subject matter expert", "sme"],
  ["technical account manager", "tam"],
  ["customer service representative", "csr"],
  ["customer service rep", "csr"],
  ["customer support representative", "csr"],
  ["united states", "usa"],
  ["united kingdom", "uk"],
  ["administrative assistant", "adminassistant"],
  ["admin assistant", "adminassistant"],
  // Words people write both apart and joined, each pair seen both ways in the site's searches.
  ["cyber security", "cybersecurity"],
  ["information security", "cybersecurity"],
  ["infosec", "cybersecurity"],
  ["governance risk and compliance", "grc"],
  ["governance, risk and compliance", "grc"],
  ["governance, risk, and compliance", "grc"],
  ["governance risk & compliance", "grc"],
  ["governance, risk & compliance", "grc"],
  ["governance risk compliance", "grc"],
  ["service now", "servicenow"],
  ["power bi", "powerbi"],
  ["power apps", "powerapps"],
  ["non profit", "nonprofit"],
  ["pre sales", "presales"],
  ["health care", "healthcare"],
  ["co ordinator", "coordinator"],
  ["co op", "coop"],
  ["copy editor", "copyeditor"],
  ["pl sql", "plsql"],
  ["rev ops", "revops"],
  ["start up", "startup"],
  ["sales force", "salesforce"],
  ["well being", "wellbeing"],
  ["fin crime", "fincrime"],
  ["book keeping", "bookkeeping"],
  ["book keeper", "bookkeeper"],
  ["auto cad", "autocad"],
  ["data base", "database"],
  ["dot net", "dotnet"],
  ["spring boot", "springboot"],
  ["react js", "react"],
  ["node js", "node"],
  ["vue js", "vue"],
  ["angular js", "angular"],
  ["next js", "nextjs"],
  ["flight attendant", "flightattendant"],
];

/** Single words written short; "eng" and "dev" are left alone, since they stand for engineering and development as often as engineer and developer. */
const WORDS: Record<string, string> = withoutPrototype({
  sr: "senior",
  snr: "senior",
  jr: "junior",
  mgr: "manager",
  asst: "assistant",
  assoc: "associate",
  coord: "coordinator",
  internship: "intern",
  intership: "intern",
  internships: "interns",
  reactjs: "react",
  nodejs: "node",
  vuejs: "vue",
  angularjs: "angular",
  aiml: "ai/ml",
  uiux: "ui/ux",
  uxui: "ux/ui",
  // British spellings, each seen in the site's searches or common in UK and Commonwealth postings; "-isation" words are handled by rule below.
  programme: "program",
  programmes: "programs",
  centre: "center",
  centres: "centers",
  modelling: "modeling",
  modeller: "modeler",
  labour: "labor",
  labourer: "laborer",
  behaviour: "behavior",
  behavioural: "behavioral",
  catalogue: "catalog",
  licence: "license",
  defence: "defense",
  colour: "color",
  analyse: "analyze",
  analyser: "analyzer",
  travelling: "traveling",
  fulfilment: "fulfillment",
  enrolment: "enrollment",
  jewellery: "jewelry",
  paediatric: "pediatric",
  paediatrics: "pediatrics",
  orthopaedic: "orthopedic",
  orthopaedics: "orthopedics",
  anaesthetist: "anesthetist",
  anaesthesia: "anesthesia",
  anaesthesiology: "anesthesiology",
  haematology: "hematology",
  gynaecology: "gynecology",
  oesophageal: "esophageal",
  // Gendered job words and the neutral title employers now post, after NL-Augmenter's and AugLy's word lists.
  waitress: "waiter",
  waitresses: "waiters",
  stewardess: "flightattendant",
  draftsman: "drafter",
  draughtsman: "drafter",
  draughtsperson: "drafter",
  salesman: "salesperson",
  saleswoman: "salesperson",
  "1": "i",
  "2": "ii",
  "3": "iii",
  "4": "iv",
});

/** Acronyms with more than one common meaning, searched under each; "TPM" is a program manager at one employer and a product manager at the next. */
const AMBIGUOUS: Record<string, string[]> = withoutPrototype({
  tpm: ["technical program manager", "technical product manager"],
  pm: ["product manager", "project manager", "program manager"],
  admin: ["administrator", "administrative"],
  ops: ["operations"],
  rep: ["representative"],
  reps: ["representative"],
  dev: ["developer", "development"],
});

/** Misspellings that are also words, searched both ways: "costumer service" is nearly always customer service, but a theatre still hires costumers. */
const MAYBE_MISSPELLED: Record<string, string[]> = withoutPrototype({
  costumer: ["customer"],
  principle: ["principal"],
});

/** The short forms a posting may use for a search word, so "Administrator" finds "Sales Force Admin" and "Operations Manager" finds "Ops Manager". */
const SHORT_FORMS = new Map<string, string[]>();
for (const [short, meanings] of Object.entries(AMBIGUOUS)) {
  for (const meaning of meanings.filter((meaning) => !meaning.includes(" "))) {
    SHORT_FORMS.set(meaning, [...(SHORT_FORMS.get(meaning) ?? []), short]);
  }
}
export function shortFormsOf(word: string): string[] {
  return SHORT_FORMS.get(word) ?? [];
}

/** Misspellings seen in the site's searches that the one-slip rule cannot reach, because the word is short or the slip moves two letters. */
const MISSPELLINGS: Record<string, string> = withoutPrototype({
  cheif: "chief",
  jounir: "junior",
  manegment: "management",
  restraunt: "restaurant",
  acess: "access",
  promt: "prompt",
  suppy: "supply",
});

const PHRASE_PATTERN = new RegExp(
  `\\b(?:${[...PHRASES]
    .sort((a, b) => b[0].length - a[0].length)
    .map(([phrase]) => phrase.replace(/ /g, "\\s+"))
    .join("|")})\\b`,
  "g",
);
const PHRASE_TOKEN = new Map(PHRASES.map(([phrase, token]) => [phrase, token]));

/** A title in its one spelling: lowercase, hyphens and dots as spaces, phrases as their tokens and short words written out; `keepWords` leaves each phrase's own words before its token, so a posting titled "Site Reliability Engineer" still answers a search for "Engineer". */
export function normalizeTitle(text: string, keepWords = false, phrases = true): string {
  // Fancy and full-width letters fold to plain ones and accents come off, as AugLy's font and diacritic perturbations would otherwise defeat the match.
  const spaced = text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g, "")
    .replace(/\.net\b/g, " dotnet")
    .replace(/\b(sde|swe|sdet)(\d)\b/g, "$1 $2")
    .replace(/[-–—.]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const phrased = !phrases
    ? spaced
    : spaced.replace(PHRASE_PATTERN, (match) => {
        const token = PHRASE_TOKEN.get(match.replace(/\s+/g, " ")) ?? match;
        return keepWords && token !== match ? `${match} ${token}` : token;
      });
  return phrased
    .split(" ")
    .map((word) => WORDS[word] ?? word.replace(/isation(al)?(s?)$/, "ization$1$2"))
    .join(" ");
}

/** Words of the phrases above and of common titles, which a search's typos are corrected to before phrases are read, so "machine leaning" still becomes "ml". */
const VOCABULARY = new Set(
  [
    ...PHRASES.flatMap(([phrase]) => phrase.split(" ")),
    ..."engineer engineering developer development manager management analyst analytics scientist science designer design director associate assistant coordinator specialist consultant administrator architect technician representative executive marketing product project program software senior junior principal intern internship operations security business finance financial accountant recruiter support customer success platform infrastructure frontend backend fullstack devops mobile android research researcher".split(
      " ",
    ),
  ].filter((word) => word.length >= 6),
);

/** A search with each misspelled word put right, when exactly one known word is one slip away from it. */
function corrected(role: string): string {
  return role
    .toLowerCase()
    .split(/\s+/)
    .map((word) => {
      if (MISSPELLINGS[word]) return MISSPELLINGS[word];
      if (VOCABULARY.has(word)) return word;
      const fixes = [...VOCABULARY].filter((known) => typoOf(word, known));
      return fixes.length === 1 ? fixes[0]! : word;
    })
    .join(" ");
}

/** The searches a role stands for: one per side of a slash ("AI/ML Engineer" is an AI engineer or an ML engineer) and one per meaning of an ambiguous acronym. */
export function roleSpellings(role: string): string[] {
  const fixed = corrected(role);
  // The phrase's words are searched as well as its token, since "Manager, Customer Success" holds no "customer success manager" for a token to stand in for.
  const spellings = [normalizeTitle(fixed), normalizeTitle(fixed, false, false)];
  const out = new Set<string>();
  for (const spelling of spellings) {
    let variants: string[][] = [[]];
    for (const word of spelling.split(" ").filter(Boolean)) {
      const sides = /^[a-z]+(?:\/[a-z]+)+$/.test(word) ? word.split("/") : [word];
      // The acronym itself stays among its meanings, so "TPM" still finds a posting titled "TPM, Payments".
      const meanings = sides.flatMap((side) => [side, ...(AMBIGUOUS[side] ?? MAYBE_MISSPELLED[side] ?? [])]);
      variants = variants.flatMap((prefix) =>
        meanings.map((meaning) => [...prefix, ...normalizeTitle(meaning).split(" ")]),
      );
    }
    for (const words of variants) out.add(words.join(" "));
  }
  return [...out];
}

/** A search word as a title would hold it: a plural "Projects" asks for a project, which the matcher's own optional "s" then covers. */
export function singularWord(word: string): string {
  return word.length > 4 && word.endsWith("s") && !/(?:ss|us|is)$/.test(word) ? word.slice(0, -1) : word;
}

/** Whether a title word is the search word with one slip of the keyboard: one letter added, dropped, changed or two swapped, in a word of six letters or more that keeps its first letter. */
export function typoOf(word: string, titleWord: string): boolean {
  if (word.length < 6 || titleWord[0] !== word[0] || word === titleWord) return false;
  const [a, b] = [word, /[^s]s$/.test(titleWord) && !word.endsWith("s") ? titleWord.slice(0, -1) : titleWord];
  if (a === b) return false;
  // Two real words a letter apart are two jobs ("Senior" and "Sensor", "Writer" and "Waiter"); a slip leaves at least one side misspelled.
  if (isKnownWord(a) && (isKnownWord(b) || isKnownWord(titleWord))) return false;
  if (a.length === b.length) {
    const diff = [...a].flatMap((letter, i) => (letter === b[i] ? [] : [i]));
    // A last letter changed is another word ("managed" for "manager"), never a slip.
    if (diff.length === 1) return diff[0] !== a.length - 1;
    return diff.length === 2 && diff[1] === diff[0]! + 1 && a[diff[0]!] === b[diff[1]!] && a[diff[1]!] === b[diff[0]!];
  }
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  if (long.length - short.length !== 1) return false;
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  return short.slice(i) === long.slice(i + 1);
}

/** A field named for the job that does it, read so only when it ends the search: "Data Science" finds data scientists, "Prompt Engineering" prompt engineers. */
const FIELD_TO_ROLE: Record<string, string> = withoutPrototype({
  engineering: "engineer",
  development: "developer",
  management: "manager",
  design: "designer",
  analytics: "analyst",
  science: "scientist",
  accounting: "accountant",
  recruiting: "recruiter",
  recruitment: "recruiter",
  nursing: "nurse",
  consulting: "consultant",
  teaching: "teacher",
  writing: "writer",
  editing: "editor",
  research: "researcher",
  testing: "tester",
  annotation: "annotator",
  marketing: "marketer",
});

/** A job and its field, which an intern or lead title uses for the other: "Product Management Intern" is a product manager intern. */
const FIELD_PAIRS = new Map<string, string>([
  ["engineer", "engineering"],
  ["developer", "development"],
  ["manager", "management"],
  ["scientist", "science"],
  ["designer", "design"],
  ["analyst", "analytics"],
  ["accountant", "accounting"],
  ["recruiter", "recruiting"],
  ["marketer", "marketing"],
]);
for (const [role, field] of [...FIELD_PAIRS]) FIELD_PAIRS.set(field, role);
export function fieldFormOf(word: string): string | undefined {
  return FIELD_PAIRS.get(word);
}

/** Words the matcher also reads another way; kept out of widening, where "tech" or "testing" would pull in whole families of titles. */
const LOOSE_WORDS: Record<string, string[]> = withoutPrototype({
  testing: ["test", "tester"],
  lab: ["laboratory"],
  laboratory: ["lab"],
  tech: ["technical", "technician", "technology"],
  technical: ["tech"],
  technician: ["tech"],
  website: ["web"],
  web: ["website"],
  architectural: ["architecture"],
  architecture: ["architectural"],
  finance: ["financial"],
  financial: ["finance"],
  agentic: ["agent"],
});

/** Phrases that name the same job, each read as the other. */
const LOOSE_PHRASES: Array<[RegExp, string]> = [
  [/\bcustomer support\b/, "customer service"],
  [/\bcustomer service\b/, "customer support"],
];

/** Words that mark a technology role, where a developer and an engineer are the same job; a sales engineer is not a sales developer. */
const TECH_WORDS = new Set(
  "software web frontend backend fullstack mobile ios android java javascript typescript python node react angular vue nextjs dotnet c# c++ golang go rust ruby rails php scala kotlin swift ai ml genai llm data bi etl sql cloud devops salesforce servicenow sharepoint sap oracle workday game unity blockchain embedded firmware api platform".split(
    " ",
  ),
);

/** A search in the one spelling plus the matcher's looser readings of it: a field for its job, short and long forms, and developer for engineer in technology roles. */
export function looseSpellings(spelling: string): string[] {
  const out = new Set([spelling]);
  for (const [pattern, other] of LOOSE_PHRASES) if (pattern.test(spelling)) out.add(spelling.replace(pattern, other));
  for (const base of [...out]) {
    const words = base.split(" ");
    const tech = words.some((word) => TECH_WORDS.has(word));
    let variants: string[][] = [[]];
    words.forEach((word, i) => {
      const options = [word, ...(LOOSE_WORDS[word] ?? [])];
      // A field alone ("Management") is a search for the field, not every manager; with a qualifier ("Vendor Management") it is the job.
      if (i > 0 && i === words.length - 1 && FIELD_TO_ROLE[word]) options.push(FIELD_TO_ROLE[word]);
      if (tech && word === "developer") options.push("engineer");
      if (tech && word === "engineer") options.push("developer");
      variants = variants.flatMap((prefix) => options.map((option) => [...prefix, option])).slice(0, 64);
    });
    for (const variant of variants) out.add(variant.join(" "));
  }
  return [...out];
}

/** A word spelled right: one of O*NET's occupation-title words or a word this table corrects typos to. */
function isKnownWord(word: string): boolean {
  return TITLE_WORDS.has(word) || VOCABULARY.has(word);
}
