/** One spelling for the many ways a job title is written, so a search and a posting compare like with like. Every phrase here was seen both spelled out and abbreviated in the site's own searches. */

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
];

/** Single words written short; "eng" and "dev" are left alone, since they stand for engineering and development as often as engineer and developer. */
const WORDS: Record<string, string> = {
  sr: "senior",
  snr: "senior",
  jr: "junior",
  mgr: "manager",
  asst: "assistant",
  assoc: "associate",
  coord: "coordinator",
  "1": "i",
  "2": "ii",
  "3": "iii",
  "4": "iv",
};

/** Acronyms with more than one common meaning, searched under each; "TPM" is a program manager at one employer and a product manager at the next. */
const AMBIGUOUS: Record<string, string[]> = {
  tpm: ["technical program manager", "technical product manager"],
};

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
  const spaced = text
    .toLowerCase()
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/[-–.]/g, " ")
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
    .map((word) => WORDS[word] ?? word)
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
      const meanings = sides.flatMap((side) => AMBIGUOUS[side] ?? [side]);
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
