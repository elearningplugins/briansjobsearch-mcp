import { LEGAL_SUFFIXES, normalizeCompanyName } from "./catalog.js";

/** Trailing words that say what form, region or line of business a company has, never which company it is. */
const QUALIFIERS = new Set([
  // Legal forms the catalog's own suffix list does not already drop.
  "pte",
  "pvt",
  "private",
  "pty",
  "llp",
  "lp",
  "pbc",
  "srl",
  "sas",
  "sarl",
  // Structure.
  "group",
  "holding",
  "holdings",
  "company",
  "companies",
  "international",
  "intl",
  "global",
  "worldwide",
  "enterprises",
  // Lines of business so broad that "Palantir" and "Palantir Technologies" are one employer.
  "technologies",
  "technology",
  "tech",
  "labs",
  "lab",
  "software",
  "systems",
  "solutions",
  "digital",
  "consulting",
  "services",
  "health",
  "healthcare",
  "investments",
  // Regional arms, as boards name them: "Knight Frank MENA", "Remote VA PH".
  "hq",
  "uk",
  "us",
  "usa",
  "eu",
  "emea",
  "mena",
  "apac",
  "latam",
  "anz",
  "ph",
  "india",
  "europe",
  "americas",
  "asia",
  "africa",
  "canada",
  "australia",
  // Careers-site words a board adds to its own name.
  "careers",
  "jobs",
]);

/** "Résidence" and "Residence" are one word; without this the accented letter splits it in two. */
function foldAccents(name: string): string {
  return name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
}

/** A name as words, without legal suffixes, "the", "and", apostrophes or a parenthetical like "(fka ...)". */
function nameWords(name: string): string[] {
  const plain = foldAccents(name)
    .replace(/\([^)]*\)/g, " ")
    .replace(/['’]/g, "")
    // Hyphens become spaces before legal words are shed, so "LTD-AAA" loses "ltd" just as "Ltd Aaa" does.
    .replace(/-/g, " ");
  return normalizeCompanyName(plain)
    .split(/[\s-]+/)
    .filter((word) => word && word !== "and");
}

/** A name run together, then again with each trailing qualifier shed; the last word always stays. */
function spellings(words: string[]): string[] {
  const out = [words.join("")];
  let kept = words;
  while (kept.length > 1 && QUALIFIERS.has(kept[kept.length - 1])) {
    kept = kept.slice(0, -1);
    out.push(kept.join(""));
  }
  return out;
}

/** Whether two names are one employer: equal run together, or once one sheds trailing qualifiers. */
export function sameCompany(a: string, b: string): boolean {
  const left = nameWords(a);
  const right = nameWords(b);
  if (!left.length || !right.length) return false;
  const leftJoined = left.join("");
  const rightJoined = right.join("");
  return spellings(left).includes(rightJoined) || spellings(right).includes(leftJoined);
}

/** Short words that join a name rather than distinguish it, in the languages boards are named in. */
const JOINERS = new Set([
  "and",
  "of",
  "the",
  "for",
  "de",
  "du",
  "la",
  "le",
  "les",
  "des",
  "en",
  "et",
  "y",
  "del",
  "da",
  "und",
]);

/** A name's words as written, parentheticals kept, since "(EKONID)" can be the only part two spellings share. */
function writtenWords(name: string): string[] {
  return foldAccents(name)
    .toLowerCase()
    .replace(/['’]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** The first word that names something, rather than joining, qualifying or giving a legal form. */
function leadWord(words: string[]): string {
  return words.find((w) => !JOINERS.has(w) && !QUALIFIERS.has(w) && !LEGAL_SUFFIXES.has(w)) ?? "";
}

/** Whether `words` abbreviate to `other` or to one of its words: "AIB", "ACED", "ACL - Access and Content". */
function abbreviates(words: string[], other: string[]): boolean {
  if (words.length < 2) return false;
  // With and without joiners and a trailing qualifier: "The Assurance Group" is TAG, "MSF India" MSF.
  const named = words.filter((w) => !JOINERS.has(w));
  const forms = [words, named, named.slice(0, QUALIFIERS.has(named[named.length - 1]) ? -1 : named.length)];
  return forms.some((form) => {
    const initials = form.map((w) => w[0]).join("");
    return initials.length >= 2 && (other.join("") === initials || other.includes(initials));
  });
}

/** Whether two names plausibly share an employer, for a board something else vouches for; never a guess. */
export function relatedCompany(a: string, b: string): boolean {
  if (sameCompany(a, b)) return true;
  const left = writtenWords(a);
  const right = writtenWords(b);
  const leftJoined = left.join("");
  const rightJoined = right.join("");
  if (Math.min(leftJoined.length, rightJoined.length) < 3) return false;
  // "Ahli Bank" is "ahlibank SAOG"; five letters at least, or "Ace" would sit inside "Grace Hospital".
  const [shorter, longer] =
    leftJoined.length <= rightJoined.length ? [leftJoined, rightJoined] : [rightJoined, leftJoined];
  if (shorter.length >= 5 && longer.includes(shorter)) return true;
  // Two spellings agree on the word that names the company: "ADL Accounting" and "ADL Accountants".
  const leftLead = leadWord(left);
  const rightLead = leadWord(right);
  if (leftLead.length >= 3 && right.includes(leftLead)) return true;
  if (rightLead.length >= 3 && left.includes(rightLead)) return true;
  // A brand that runs its name into a suffix: "Access Physical Therapy" is "AccessPT".
  if (
    Math.min(leftLead.length, rightLead.length) >= 4 &&
    (leftLead.startsWith(rightLead) || rightLead.startsWith(leftLead))
  ) {
    return true;
  }
  return abbreviates(left, right) || abbreviates(right, left);
}

/** Whether a name says nothing the token does not, as a name derived from the token never does. */
export function nameIsToken(name: string, token: string): boolean {
  const squash = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
  return squash(name) === squash(token);
}
