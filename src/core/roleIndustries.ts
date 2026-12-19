/**
 * Which catalog industries a kind of role concentrates in.
 *
 * The catalog knows a board's platform, token and industry, and nothing about
 * what it posts. That last field is the only signal in it that bears on the
 * question a sweep is asking, and it has been used until now only as a hard
 * filter — where it is dangerous, because a third of the catalog records no
 * industry at all and filtering on it silently drops those rows.
 *
 * As an *ordering* hint it is free and safe. A software engineering role is
 * far likelier to sit on a software company's board than on a dental
 * practice's, so reading the software companies first finds one sooner. Every
 * other board is still read, in its original order, immediately afterwards —
 * so a board whose industry the dataset never recorded, or recorded wrongly,
 * costs a later read and never a missed job.
 *
 * **Only concentrated families are listed here, and that is the whole design.**
 * Every company on earth employs an accountant, a recruiter and an office
 * manager, so an industry hint for those families would be noise dressed as
 * evidence: it would push a real answer *back* as often as forward. A family
 * with no entry gets no hint and is swept in catalog order, which is the right
 * answer rather than a missing one. That is also what stops a tech-weighted
 * ordering leaking into a nurse or warehouse search.
 *
 * Keys are `roleFamily()` values. Values are lowercased dataset industries,
 * exactly as `CatalogRow.industry` spells them — a test asserts every one of
 * them actually occurs in the shipped catalog, because a typo here is invisible
 * at runtime: it would simply order nothing and never say so.
 */

/** The industries a software-shaped role concentrates in. */
const TECH = [
  "computer software",
  "information technology and services",
  "internet",
  "computer & network security",
  "computer hardware",
  "computer networking",
  "information services",
  "semiconductors",
  "telecommunications",
  "computer games",
  "wireless",
];

const HEALTHCARE = [
  "hospital & health care",
  "medical practice",
  "mental health care",
  "health, wellness and fitness",
  "individual & family services",
  "medical devices",
  "pharmaceuticals",
  "biotechnology",
  "veterinary",
];

const EDUCATION = [
  "e-learning",
  "education management",
  "higher education",
  "primary/secondary education",
  "professional training & coaching",
];

const INDUSTRIAL = [
  "mechanical or industrial engineering",
  "machinery",
  "automotive",
  "aviation & aerospace",
  "defense & space",
  "electrical/electronic manufacturing",
  "industrial automation",
  "oil & energy",
  "renewables & environment",
  "civil engineering",
  "construction",
  "building materials",
];

/**
 * family -> the industries its roles cluster in.
 *
 * Absent families are deliberate. See the note above: a horizontal role gets no
 * hint, because every industry employs one.
 */
export const FAMILY_INDUSTRIES: Readonly<Record<string, readonly string[]>> = {
  // Software-shaped families. These are the ones a job seeker most often
  // searches for and the ones the catalog separates most cleanly.
  "software engineer": TECH,
  devops: TECH,
  qa: TECH,
  "data scientist": TECH,
  "data analyst": TECH,
  security: [...TECH, "security and investigations"],
  "product manager": TECH,
  designer: [...TECH, "design", "marketing and advertising"],
  "technical writer": TECH,
  "engineering manager": TECH,
  "system administrator": TECH,
  "business analyst": [...TECH, "management consulting", "financial services"],

  // Concentrated non-software families. Each is here because the catalog
  // genuinely separates it, not because it happened to be easy to write.
  nurse: HEALTHCARE,
  "instructional designer": EDUCATION,
  "mechanical engineer": INDUSTRIAL,
  technician: [
    "construction",
    "facilities services",
    "machinery",
    "automotive",
    "mechanical or industrial engineering",
    "electrical/electronic manufacturing",
    "utilities",
    "oil & energy",
    "industrial automation",
  ],
  paralegal: ["law practice", "legal services"],
  accountant: ["accounting", "financial services", "banking", "management consulting"],
  "supply chain": [
    "logistics and supply chain",
    "transportation/trucking/railroad",
    "warehousing",
    "wholesale",
    "package/freight delivery",
    "import and export",
  ],
};

/**
 * The industries to read first for this family, lowercased.
 *
 * An empty set means "no hint": the caller must then leave the slice in
 * catalog order rather than invent one.
 */
export function industriesForFamily(family: string | null): Set<string> {
  if (!family) return new Set();
  return new Set(FAMILY_INDUSTRIES[family] ?? []);
}
