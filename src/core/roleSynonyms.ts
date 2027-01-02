/**
 * Adjacent job titles for a role term.
 *
 * Employers name the same job a dozen ways, and a search for the phrase a
 * candidate happens to say misses the rest. Asking for "QA" should not miss
 * "Software Engineer in Test", and asking for "Product Manager" should not miss
 * "Product Owner".
 *
 * Two callers, with different needs:
 *
 * - `plan_search` suggests these back to the assistant, which decides whether to
 *   search them. Each extra title is a whole extra round of searches, so
 *   widening there is expensive and stays a human/assistant choice.
 * - `expand_boards` applies them to title matching for free. The board has
 *   already been fetched in full, so matching more titles against postings
 *   already in memory costs nothing and only ever finds more.
 *
 * Deliberately not a taxonomy. It is a short list of the confusions that
 * actually cost matches, kept small enough to read and argue with.
 */

import { roleSpellings } from "./titleEquivalents.js";

/**
 * Each entry: the trigger words that select the group, then the titles it
 * expands to. A group fires when the role term contains any trigger as a whole
 * word, so "Senior QA Engineer" and "QA" both reach the quality group.
 */
interface SynonymGroup {
  triggers: string[];
  titles: string[];
  /**
   * Phrases that veto the group even when a trigger fires. The bare triggers
   * "developer" and "designer" are the ones that need this: a Curriculum
   * Developer is not a Software Developer, and an Instructional Designer is not
   * a Product Designer. Both were widening into engineering and product design.
   */
  excludes?: string[];
  /**
   * Titles that are adjacent but not the same job, kept apart from the rest.
   *
   * The quality group is the clear case. "Quality Assurance Engineer" is the
   * same job as "QA Engineer" and belongs in `titles`. "Test Engineer" is not:
   * because a title matches when all its words appear, it also matches
   * "Mechanical Test Engineer", "HiL Test Engineer" and "Senior HIL Test &
   * Validation Engineer" — hardware roles reached through a software search.
   *
   * Measured 2026-08-27 on Greenhouse over 30 days: literal "QA Engineer"
   * returned 104 postings and the widened set returned 675, with a visible
   * share of the difference being manufacturing and hardware test.
   *
   * So breadth becomes the caller's choice rather than a property of the table.
   */
  broad?: string[];
  /** Other names for the group's jobs, matched against titles but never queried on their own, since each would spend a search on postings the titles above already reach. */
  variants?: string[];
  /** Variants that reach outside software, emitted only at broad breadth. */
  broadVariants?: string[];
  /** Leadership titles every role in the group widens to; a role that leads people gets these alone, since a director of QA is not looking for QA engineer postings. */
  leaders?: string[];
  /** Leadership titles that reach outside software, emitted only at broad breadth. */
  broadLeaders?: string[];
  /** Whether "manager" in a role means leading people here, as in "QA Manager"; a Product Manager leads no one. */
  managerLeads?: boolean;
}

const GROUPS: SynonymGroup[] = [
  {
    triggers: ["qa", "sdet", "quality", "test", "tester", "testing", "automation"],
    titles: [
      "QA Engineer",
      "QA Analyst",
      "QA Automation Engineer",
      "Quality Assurance Engineer",
      "Test Automation Engineer",
      "Software Engineer in Test",
      "Software Development Engineer in Test",
      "SDET",
    ],
    // The same job under another head noun: a title holds every word of some role, so "QA Engineer" alone never reaches "QA Tester" or "Test Analyst".
    variants: [
      "QA Lead",
      "QA Architect",
      "QA Tester",
      "QA Specialist",
      "SQA Engineer",
      "SQA Developer",
      "QE Engineer",
      "Software Tester",
      "Automation Tester",
      "Game Tester",
      "Test Analyst",
      "Quality Assurance Analyst",
      "Quality Assurance Specialist",
      "Quality Assurance Lead",
    ],
    // Each of these is two common words, so each reaches well outside software:
    // "Test Engineer" into mechanical and hardware validation, "Quality
    // Engineer" into manufacturing QA, "Automation Engineer" into industrial
    // automation, "Release Engineer" into build and infrastructure.
    broad: ["Quality Engineer", "Test Engineer", "Automation Engineer", "Release Engineer"],
    broadVariants: ["Test Lead"],
    leaders: [
      "QA Manager",
      "Quality Assurance Manager",
      "QA Engineering Manager",
      "Quality Engineering Manager",
      "Director of QA",
      "Director of Quality Assurance",
      "Director of Quality Engineering",
      "Head of QA",
      "Head of Quality Assurance",
      "Head of Quality Engineering",
      "VP of Quality Engineering",
      "VP of Quality Assurance",
    ],
    // "Quality Manager" and "Test Manager" are as often a plant's or a lab's as software's.
    broadLeaders: ["Quality Manager", "Test Manager", "Director of Quality", "Head of Quality", "VP of Quality"],
    managerLeads: true,
  },
  {
    triggers: ["product manager", "product owner", "product lead", "pm"],
    titles: [
      "Product Manager",
      "Senior Product Manager",
      "Product Owner",
      "Product Lead",
      "Technical Product Manager",
      "Group Product Manager",
    ],
    leaders: ["Director of Product", "Head of Product", "VP of Product", "Director of Product Management"],
  },
  {
    triggers: [
      "software engineer",
      "developer",
      "swe",
      "sde",
      "software development engineer",
      "programmer",
      "mobile engineer",
      "ios",
      "android",
    ],
    titles: [
      "Software Engineer",
      "Software Developer",
      "Backend Engineer",
      "Frontend Engineer",
      "Full Stack Engineer",
      "Platform Engineer",
      "Application Developer",
      "Mobile Engineer",
      "iOS Engineer",
      "Android Engineer",
    ],
    excludes: [
      "curriculum developer",
      "instructional developer",
      "business developer",
      "land developer",
      "real estate developer",
      // A tester's titles hold "software engineer" and "developer" but are the quality group's, so widening a QA search twice never reaches every software title.
      "in test",
      "qa developer",
      "test developer",
    ],
    leaders: [
      "Software Engineering Manager",
      "Software Engineering Team Lead",
      "Software Team Lead",
      "Software Team Leader",
      "Software Development Manager",
      "Director of Software Engineering",
      "Head of Software Engineering",
      "Director of Engineering",
      "Head of Engineering",
      "VP of Engineering",
    ],
    managerLeads: true,
  },
  {
    triggers: ["devops", "sre", "reliability", "infrastructure", "platform"],
    titles: [
      "DevOps Engineer",
      "Site Reliability Engineer",
      "Infrastructure Engineer",
      "Platform Engineer",
      "Cloud Engineer",
      "Systems Engineer",
    ],
    leaders: [
      "DevOps Manager",
      "SRE Manager",
      "Head of DevOps",
      "Head of SRE",
      "Head of Infrastructure",
      "Director of Infrastructure",
      "Director of Platform Engineering",
    ],
    managerLeads: true,
  },
  {
    // "ai engineer" is one of the most-searched titles on the site and matched
    // nothing here, so it got no widening and no ordering at all — it fell
    // through to a raw catalog crawl. The multi-word triggers are substring
    // matches and the single-word ones are whole-word, so "llm" cannot fire on
    // "html"; bare "ai" is deliberately absent for the same reason.
    triggers: [
      "data scientist",
      "data engineer",
      "analytics",
      "machine learning",
      "ml",
      "ai engineer",
      "ai/ml",
      "artificial intelligence",
      "generative ai",
      "genai",
      "llm",
    ],
    titles: [
      "Data Engineer",
      "Data Scientist",
      "Analytics Engineer",
      "Machine Learning Engineer",
      "AI Engineer",
      "Research Engineer",
    ],
    leaders: [
      "Head of Data",
      "Director of Data",
      "Data Science Manager",
      "Head of Data Science",
      "Director of Data Science",
      "Head of Machine Learning",
      "Head of AI",
    ],
    managerLeads: true,
  },
  {
    // Apart from the group above, which answered an analyst search with machine learning and research engineers and never with a BI title.
    triggers: ["data analyst", "business intelligence", "bi analyst", "reporting analyst"],
    titles: [
      "Data Analyst",
      "Business Intelligence Analyst",
      "BI Analyst",
      "Reporting Analyst",
      "Insights Analyst",
      "Analytics Engineer",
    ],
  },
  {
    triggers: ["designer", "ux", "ui", "product design"],
    excludes: ["instructional designer", "curriculum designer", "learning experience designer"],
    titles: ["Product Designer", "UX Designer", "UI Designer", "UX Researcher", "Design Lead", "Interaction Designer"],
    leaders: [
      "Design Manager",
      "Head of Design",
      "Director of Design",
      "Head of Product Design",
      "Director of Product Design",
      "VP of Design",
    ],
    managerLeads: true,
  },
  {
    triggers: ["support", "customer success", "solutions", "sales engineer"],
    titles: [
      "Customer Success Manager",
      "Solutions Engineer",
      "Sales Engineer",
      "Support Engineer",
      "Technical Account Manager",
      "Professional Services Consultant",
      "Implementation Consultant",
    ],
  },
  // Security. "Cyber Threat Intelligence" widened to nothing at all, so a board
  // carrying "Threat Intelligence Analyst" was filtered out for not containing
  // the exact phrase — the same failure that made "Software Engineer in Test"
  // miss "Software *Development* Engineer in Test".
  {
    triggers: [
      "security",
      "cyber",
      "threat intelligence",
      "infosec",
      "appsec",
      "soc analyst",
      "incident response",
      "penetration",
      "pentest",
      "grc",
      "cybersecurity",
      "information security",
    ],
    titles: [
      "Security Engineer",
      "Security Analyst",
      "Cyber Security Engineer",
      "Cyber Security Analyst",
      "Information Security Analyst",
      "Threat Intelligence Analyst",
      "Cyber Threat Intelligence Analyst",
      "Threat Detection Engineer",
      "SOC Analyst",
      "Security Operations Analyst",
      "Incident Response Analyst",
      "Application Security Engineer",
      "Product Security Engineer",
      "Detection Engineer",
      "Penetration Tester",
      "Security Architect",
      "GRC Analyst",
      "Security Compliance Analyst",
    ],
  },
  // Programme and project delivery. Deliberately separate from the product
  // group: a Program Manager and a Product Manager are different jobs, and the
  // existing "pm" trigger reaches only the latter.
  {
    triggers: [
      "program manager",
      "programme manager",
      "project manager",
      "delivery manager",
      "scrum master",
      "tpm",
      "program management",
      "project management",
    ],
    titles: [
      "Program Manager",
      "Technical Program Manager",
      "Senior Program Manager",
      "Project Manager",
      "Technical Project Manager",
      "Delivery Manager",
      "Scrum Master",
      "Agile Coach",
      "Portfolio Manager",
      "Implementation Manager",
    ],
  },
  {
    triggers: ["business analyst", "systems analyst", "business systems", "requirements analyst"],
    titles: [
      "Business Analyst",
      "Senior Business Analyst",
      "Business Systems Analyst",
      "Systems Analyst",
      "Product Analyst",
      "Operations Analyst",
      "Process Analyst",
    ],
  },
  {
    triggers: ["technical writer", "documentation", "content designer", "tech writer"],
    titles: [
      "Technical Writer",
      "Senior Technical Writer",
      "Documentation Engineer",
      "Content Designer",
      "Information Developer",
      "Documentation Specialist",
    ],
  },
  {
    triggers: ["copywriter", "copy writer", "content writer", "content strategist", "content editor", "copyeditor"],
    titles: ["Copywriter", "Content Writer", "Content Strategist", "Content Editor", "Copy Editor"],
  },
  {
    // .NET and C# name one stack; "dotnet" is how the matcher spells ".NET".
    triggers: ["dotnet", "csharp"],
    titles: [".NET Developer", "C# Developer", ".NET Engineer", "C# Engineer"],
  },
  {
    triggers: ["recruiter", "talent acquisition", "sourcer", "recruiting"],
    titles: [
      "Recruiter",
      "Technical Recruiter",
      "Talent Acquisition Specialist",
      "Talent Acquisition Partner",
      "Sourcer",
      "Recruiting Coordinator",
    ],
  },
  // Everything below covers disciplines that had no family at all. A role with
  // no family matches only its own exact phrase, so `expand_boards` discards a
  // board carrying an obvious neighbour — the failure that made "Cyber Threat
  // Intelligence" find nothing. A survey of 52 common titles found 39 of them
  // in this state, almost all outside software.
  {
    triggers: ["account executive", "sales", "business development", "sdr", "bdr", "account manager"],
    titles: [
      "Account Executive",
      "Enterprise Account Executive",
      "Sales Development Representative",
      "Business Development Representative",
      "Account Manager",
      "Sales Manager",
      "Regional Sales Manager",
      "Inside Sales Representative",
    ],
    // A Sales *Engineer* is presales and already has a group of its own.
    excludes: ["sales engineer"],
  },
  {
    triggers: ["marketing", "demand generation", "growth", "seo", "brand", "communications"],
    titles: [
      "Marketing Manager",
      "Product Marketing Manager",
      "Content Marketing Manager",
      "Growth Marketing Manager",
      "Demand Generation Manager",
      "Digital Marketing Manager",
      "Marketing Specialist",
      "Communications Manager",
    ],
  },
  {
    triggers: [
      "accountant",
      "accounting",
      "finance",
      "financial",
      "controller",
      "bookkeeper",
      "payroll",
      "auditor",
      "fp&a",
    ],
    titles: [
      "Financial Analyst",
      "Senior Financial Analyst",
      "Staff Accountant",
      "Accountant",
      "Accounting Manager",
      "Controller",
      "Assistant Controller",
      "Bookkeeper",
      "Payroll Specialist",
      "Internal Auditor",
      "FP&A Analyst",
    ],
    // "Financial Services Consultant" and the like are sales jobs.
    excludes: ["financial advisor", "financial services representative"],
  },
  {
    triggers: [
      "system administrator",
      "sysadmin",
      "network engineer",
      "network administrator",
      "help desk",
      "helpdesk",
      "desktop support",
      "it support",
      "database administrator",
      "dba",
      "cloud architect",
      "solutions architect",
    ],
    titles: [
      "Systems Administrator",
      "Network Engineer",
      "Network Administrator",
      "Database Administrator",
      "IT Support Specialist",
      "Help Desk Technician",
      "Desktop Support Technician",
      "IT Administrator",
      "Cloud Architect",
      "Enterprise Architect",
    ],
  },
  {
    triggers: [
      "nurse",
      "rn",
      "lpn",
      "clinical",
      "physician",
      "therapist",
      "medical assistant",
      "pharmacy",
      "phlebotomist",
      "radiology",
      "caregiver",
    ],
    titles: [
      "Registered Nurse",
      "Licensed Practical Nurse",
      "Nurse Practitioner",
      "Clinical Nurse",
      "Medical Assistant",
      "Physical Therapist",
      "Occupational Therapist",
      "Respiratory Therapist",
      "Pharmacy Technician",
      "Phlebotomist",
    ],
    // Clinical research is office and site work on trials, with a family of its own below.
    excludes: ["clinical research", "clinical trial", "clinical data", "clinical operations", "clinical project"],
  },
  {
    triggers: [
      "clinical research",
      "clinical trial",
      "clinical data",
      "clinical operations",
      "clinical project",
      "study coordinator",
      "research coordinator",
    ],
    titles: [
      "Clinical Research Coordinator",
      "Clinical Research Associate",
      "Clinical Research Manager",
      "Clinical Trial Manager",
      "Clinical Project Manager",
      "Clinical Data Manager",
      "Clinical Operations Manager",
      "Study Coordinator",
    ],
  },
  {
    triggers: [
      "mechanical engineer",
      "electrical engineer",
      "civil engineer",
      "manufacturing engineer",
      "hardware",
      "controls engineer",
      "process engineer",
      "industrial engineer",
    ],
    titles: [
      "Mechanical Engineer",
      "Electrical Engineer",
      "Civil Engineer",
      "Manufacturing Engineer",
      "Hardware Engineer",
      "Design Engineer",
      "Process Engineer",
      "Industrial Engineer",
      "Controls Engineer",
      "Project Engineer",
    ],
  },
  {
    triggers: ["technician", "maintenance", "field service", "electrician", "mechanic", "installer", "hvac"],
    titles: [
      "Field Service Technician",
      "Maintenance Technician",
      "Service Technician",
      "Installation Technician",
      "Electrician",
      "HVAC Technician",
      "Mechanic",
      "Maintenance Mechanic",
    ],
    // Pharmacy Technician is clinical, and has a family above.
    excludes: ["pharmacy technician", "help desk technician", "desktop support technician"],
  },
  {
    triggers: ["paralegal", "attorney", "counsel", "legal", "compliance officer", "contracts"],
    titles: [
      "Paralegal",
      "Legal Assistant",
      "Corporate Counsel",
      "Associate General Counsel",
      "Attorney",
      "Contracts Manager",
      "Contracts Administrator",
      "Compliance Manager",
    ],
  },
  {
    triggers: ["human resources", "hr", "people operations", "people ops", "benefits", "compensation", "hris"],
    titles: [
      "HR Generalist",
      "HR Manager",
      "HR Business Partner",
      "People Operations Manager",
      "People Operations Specialist",
      "Benefits Specialist",
      "Compensation Analyst",
      "HRIS Analyst",
    ],
  },
  {
    triggers: ["supply chain", "logistics", "procurement", "inventory", "buyer", "purchasing", "sourcing"],
    titles: [
      "Supply Chain Manager",
      "Supply Chain Analyst",
      "Logistics Coordinator",
      "Logistics Manager",
      "Procurement Specialist",
      "Buyer",
      "Purchasing Manager",
      "Inventory Analyst",
      "Sourcing Specialist",
    ],
    // Warehouse floor work is a family of its own below.
    excludes: ["warehouse", "fulfillment", "forklift", "material handler", "inventory associate", "inventory clerk"],
  },
  {
    triggers: [
      "warehouse",
      "fulfillment",
      "forklift",
      "material handler",
      "picker",
      "packer",
      "shipping and receiving",
      "inventory associate",
      "inventory clerk",
    ],
    titles: [
      "Warehouse Associate",
      "Warehouse Supervisor",
      "Material Handler",
      "Forklift Operator",
      "Shipping and Receiving Clerk",
      "Fulfillment Associate",
      "Inventory Associate",
    ],
  },
  {
    // "Server" alone is left out as a trigger and a title, since it names a computer as often as a job.
    triggers: ["waiter", "waitstaff", "restaurant server", "food server", "banquet server", "cocktail server"],
    titles: ["Waiter", "Restaurant Server", "Food Server", "Banquet Server", "Food and Beverage Server"],
  },
  {
    triggers: [
      "instructional designer",
      "curriculum",
      "instructional design",
      "learning and development",
      "learning experience",
      "training",
      "elearning",
      "e-learning",
    ],
    titles: [
      "Instructional Designer",
      "Senior Instructional Designer",
      "Curriculum Developer",
      "Curriculum Designer",
      "Learning Experience Designer",
      "Learning and Development Specialist",
      "Training Specialist",
      "Training Manager",
      "eLearning Developer",
    ],
  },
  {
    triggers: [
      "executive assistant",
      "administrative assistant",
      "office manager",
      "receptionist",
      "office coordinator",
    ],
    titles: [
      "Executive Assistant",
      "Senior Executive Assistant",
      "Administrative Assistant",
      "Office Manager",
      "Office Coordinator",
      "Receptionist",
      "Operations Coordinator",
    ],
  },
  {
    triggers: ["engineering manager", "director of engineering", "vp of engineering", "head of engineering"],
    // "Quality Engineering Manager" holds "engineering manager" but leads QA, which the quality group widens.
    excludes: ["quality", "qa", "test"],
    titles: [
      "Engineering Manager",
      "Senior Engineering Manager",
      "Director of Engineering",
      "Head of Engineering",
      "VP of Engineering",
      "Software Engineering Manager",
      "Technical Lead",
    ],
  },
];

/** Seniority words that sit in front of a title and carry no role meaning. */
const SENIORITY = [
  "junior",
  "jr",
  "mid",
  "senior",
  "sr",
  "staff",
  "principal",
  "lead",
  "director",
  "head",
  "of",
  "vp",
  "intern",
  "associate",
  "i",
  "ii",
  "iii",
];

/** Strips seniority words, so "Senior QA Engineer II" reduces to "qa engineer". */
export function baseTitle(role: string): string {
  return (
    role
      .toLowerCase()
      // C# keeps its sharp as a word, so a C# search and a C search reach different families.
      .replace(/\bc#/g, "csharp")
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((word) => word && !SENIORITY.includes(word))
      .join(" ")
  );
}

function matchesTrigger(base: string, trigger: string): boolean {
  // Whole-word containment, so "ml" does not fire on "html" and "pm" does not
  // fire on "campaign".
  const words = base.split(/\s+/);
  const triggerWords = trigger.split(/\s+/);
  if (triggerWords.length === 1) return words.includes(trigger);
  return base.includes(trigger);
}

/**
 * Titles adjacent to the given roles, excluding what the caller already asked
 * for. Returns an empty array when nothing is recognised — an unknown role is
 * not an error, it just gets no help.
 */
/**
 * How far a widened set is allowed to reach.
 *
 * "broad" is the default and the old behaviour: every adjacent title, including
 * the generic ones that cross into other disciplines. "near" keeps only the
 * titles that name the same job, for a caller that would rather miss a posting
 * than sort hardware roles out of a software search.
 */
export type RoleBreadth = "near" | "broad";

/** Words that make a role a leadership one; "lead" is left out, because a QA Lead is as often a senior engineer, and "manager" counts only where a group says so. */
const LEADS_PEOPLE = /\b(?:director|head|vp|vice president|chief)\b/i;
const MANAGER = /\bmanager\b/i;

/** Words that change only a job's level; director, head, VP and lead name a different job and stay. */
const LEVEL_ONLY = new Set(SENIORITY.filter((word) => !["director", "head", "vp", "lead"].includes(word)));

/** What two titles share when they name the same search: "Senior Product Manager" folds into "Product Manager", while "Director of QA" and "Head of QA" stay apart. */
function titleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((word) => word && !LEVEL_ONLY.has(word))
    .join(" ");
}

/** The roles that fire a group: its triggers, or any title it owns. */
function firingRoles(group: SynonymGroup, written: string[], spelled: string[][]): string[] {
  // A group fires on its own titles, broad ones included, so a title the table recommends widens back to its group when searched.
  const owned = new Set(
    [...group.titles, ...(group.variants ?? []), ...(group.broad ?? []), ...(group.broadVariants ?? [])].map(baseTitle),
  );
  const ownedLeaders = new Set([...(group.leaders ?? []), ...(group.broadLeaders ?? [])].map(titleKey));
  // Excludes veto only the role holding the phrase, so "Quality Engineering Manager" asked beside "Engineering Manager" still widens the second.
  return written.filter((role, i) => {
    const bases = spelled[i]!;
    if (group.excludes?.some((phrase) => bases.some((base) => base.includes(phrase)))) return false;
    return (
      ownedLeaders.has(titleKey(role)) ||
      bases.some((base) => owned.has(base) || group.triggers.some((trigger) => matchesTrigger(base, trigger)))
    );
  });
}

/** Each role with every spelling the matcher reads it as, so "SDE", "ML Engineer" and "software devloper" reach the groups their spelled-out forms do. */
function spellingsOfRoles(written: string[]): string[][] {
  return written.map((role) => [...new Set([baseTitle(role), ...roleSpellings(role).map(baseTitle)])].filter(Boolean));
}

export function adjacentRoles(roles: string[], breadth: RoleBreadth = "broad"): string[] {
  const written = roles.filter((role) => baseTitle(role));
  if (!written.length) return [];
  const spelled = spellingsOfRoles(written);

  const asked = new Set(written.map(titleKey));
  const out = new Set<string>();

  for (const group of GROUPS) {
    const firing = firingRoles(group, written, spelled);
    if (!firing.length) continue;
    // Every role gets its group's leadership titles, since senior candidates search with the title they hold; only a role that leads people is kept from the other titles. A caller who wants no leadership postings excludes those words.
    const leads = (role: string) => LEADS_PEOPLE.test(role) || (group.managerLeads === true && MANAGER.test(role));
    const leaders = group.leaders ? firing : [];
    const contributors = group.leaders ? firing.filter((role) => !leads(role)) : firing;
    const titles = [
      ...(contributors.length ? [...group.titles, ...(group.variants ?? [])] : []),
      ...(contributors.length && breadth === "broad" ? [...(group.broad ?? []), ...(group.broadVariants ?? [])] : []),
      ...(leaders.length ? (group.leaders ?? []) : []),
      ...(leaders.length && breadth === "broad" ? (group.broadLeaders ?? []) : []),
    ];
    for (const title of titles) {
      if (!asked.has(titleKey(title))) out.add(title);
    }
  }

  return [...out];
}

/**
 * The caller's roles plus their adjacent titles — the widened set
 * `expand_boards` matches against, where widening is free.
 */
/**
 * The family a role belongs to, or null when nothing recognises it.
 *
 * Named by the first trigger of the group it matches, which is stable as long
 * as the group is — so what a board was seen to carry last week still means the
 * same thing now. Used only to decide which boards are worth reading first.
 */
export function roleFamily(role: string): string | null {
  const base = baseTitle(role);
  if (!base) return null;
  for (const group of GROUPS) {
    if (group.triggers.some((trigger) => matchesTrigger(base, trigger))) return group.triggers[0]!;
  }
  return null;
}

/** Words that made a role a leadership one before every role got its group's leaders: they keep the leadership titles in that role's queries. */
const LEAD = /\b(?:lead|leader)\b/i;

/** Titles the table emits for matching only: every group's variants, and its leadership titles when an individual-contributor title of the same group is in the list and no leadership role was asked for. */
function matchOnly(roles: string[], asked: string[]): Set<string> {
  const listed = new Set(roles.map((role) => role.toLowerCase()));
  const spelled = spellingsOfRoles(asked);
  const out = new Set<string>();
  // Titles some family of the asked roles queries as its own, so "Engineering Manager" beside "Software Engineer" keeps "Director of Engineering".
  const needed = new Set<string>();
  for (const group of GROUPS) {
    if (firingRoles(group, asked, spelled).length)
      for (const title of [...group.titles, ...(group.broad ?? [])]) needed.add(title.toLowerCase());
  }
  for (const group of GROUPS) {
    const variants = [...(group.variants ?? []), ...(group.broadVariants ?? [])];
    for (const title of variants) out.add(title.toLowerCase());
    const contributors = [...group.titles, ...variants, ...(group.broad ?? [])];
    if (!contributors.some((title) => listed.has(title.toLowerCase()))) continue;
    const senior = (role: string) =>
      LEADS_PEOPLE.test(role) || (group.managerLeads === true && (MANAGER.test(role) || LEAD.test(role)));
    if (firingRoles(group, asked, spelled).some(senior)) continue;
    for (const title of [...(group.leaders ?? []), ...(group.broadLeaders ?? [])]) out.add(title.toLowerCase());
  }
  for (const title of needed) out.delete(title);
  return out;
}

/** Leadership titles no family of the asked roles queries as a core title, which wait behind every family's core titles. */
function leadershipOnly(asked: string[]): Set<string> {
  const spelled = spellingsOfRoles(asked);
  const out = new Set<string>();
  const core = new Set<string>();
  for (const group of GROUPS) {
    for (const title of [...(group.leaders ?? []), ...(group.broadLeaders ?? [])]) out.add(title.toLowerCase());
    if (firingRoles(group, asked, spelled).length)
      for (const title of [...group.titles, ...(group.broad ?? [])]) core.add(title.toLowerCase());
  }
  for (const title of core) out.delete(title);
  return out;
}

/** The titles worth a request of their own, in order: the titles the caller wrote, every family's core titles, then leadership titles, less the match-only titles. */
export function queryRoles(roles: string[], asked: string[] = []): string[] {
  const written = asked.map((role) => role.trim()).filter((role) => baseTitle(role));
  const kept = new Set(written.map((role) => role.toLowerCase()));
  const skip = matchOnly(roles, written);
  const queried = roles.filter((role) => kept.has(role.toLowerCase()) || !skip.has(role.toLowerCase()));
  // A request cap reaches a later family's core titles before an earlier family's leadership titles, so one family's leaders cannot crowd another family out.
  const leaders = leadershipOnly(written);
  const rank = (role: string) => (kept.has(role.toLowerCase()) ? 0 : leaders.has(role.toLowerCase()) ? 2 : 1);
  return queried
    .map((role, index) => ({ role, index }))
    .sort((a, b) => rank(a.role) - rank(b.role) || a.index - b.index)
    .map(({ role }) => role);
}

export function widenRoles(roles: string[], breadth: RoleBreadth = "broad"): string[] {
  // Every role the caller wrote is kept as written: base titles drop seniority words and non-Latin letters, so deduplicating on them lost "Intern", "看護師" and "C# Developer", and an empty list matches every title.
  const out: string[] = [];
  const written = new Set<string>();
  const bases = new Set<string>();
  for (const role of roles) {
    const trimmed = role.trim();
    if (!trimmed || written.has(trimmed.toLowerCase())) continue;
    written.add(trimmed.toLowerCase());
    out.push(trimmed);
    const key = titleKey(trimmed);
    if (key) bases.add(key);
  }
  // Adjacent titles are deduplicated on their keys, since only they come from the synonym table.
  for (const role of adjacentRoles(roles, breadth)) {
    const key = titleKey(role);
    if (!key || bases.has(key)) continue;
    bases.add(key);
    out.push(role);
  }
  return out;
}
