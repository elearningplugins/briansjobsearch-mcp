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

/**
 * Each entry: the trigger words that select the group, then the titles it
 * expands to. A group fires when the role term contains any trigger as a whole
 * word, so "Senior QA Engineer" and "QA" both reach the quality group.
 */
interface SynonymGroup {
  triggers: string[];
  titles: string[];
}

const GROUPS: SynonymGroup[] = [
  {
    triggers: ["qa", "sdet", "quality", "test", "tester", "testing", "automation"],
    titles: [
      "QA Engineer",
      "QA Analyst",
      "QA Automation Engineer",
      "Quality Engineer",
      "Quality Assurance Engineer",
      "Test Engineer",
      "Test Automation Engineer",
      "Software Engineer in Test",
      "Software Development Engineer in Test",
      "SDET",
      "Automation Engineer",
      "Release Engineer",
    ],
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
      "Director of Product",
    ],
  },
  {
    triggers: ["software engineer", "developer", "swe", "programmer"],
    titles: [
      "Software Engineer",
      "Software Developer",
      "Backend Engineer",
      "Frontend Engineer",
      "Full Stack Engineer",
      "Platform Engineer",
      "Application Developer",
    ],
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
  },
  {
    triggers: ["data scientist", "data engineer", "analytics", "data analyst", "machine learning", "ml"],
    titles: [
      "Data Engineer",
      "Data Scientist",
      "Data Analyst",
      "Analytics Engineer",
      "Machine Learning Engineer",
      "Research Engineer",
    ],
  },
  {
    triggers: ["designer", "ux", "ui", "product design"],
    titles: [
      "Product Designer",
      "UX Designer",
      "UI Designer",
      "UX Researcher",
      "Design Lead",
      "Interaction Designer",
    ],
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
      "security", "cyber", "threat intelligence", "infosec", "appsec",
      "soc analyst", "incident response", "penetration", "pentest", "grc",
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
      "program manager", "programme manager", "project manager", "delivery manager",
      "scrum master", "tpm", "program management", "project management",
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
];

/** Seniority words that sit in front of a title and carry no role meaning. */
const SENIORITY = [
  "junior", "jr", "mid", "senior", "sr", "staff", "principal", "lead",
  "director", "head", "of", "vp", "intern", "associate", "i", "ii", "iii",
];

/** Strips seniority words, so "Senior QA Engineer II" reduces to "qa engineer". */
export function baseTitle(role: string): string {
  return role
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((word) => word && !SENIORITY.includes(word))
    .join(" ");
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
export function adjacentRoles(roles: string[]): string[] {
  const bases = roles.map(baseTitle).filter(Boolean);
  if (!bases.length) return [];

  const asked = new Set(bases);
  const out = new Set<string>();

  for (const group of GROUPS) {
    const fires = bases.some((base) =>
      group.triggers.some((trigger) => matchesTrigger(base, trigger)),
    );
    if (!fires) continue;
    for (const title of group.titles) {
      if (!asked.has(baseTitle(title))) out.add(title);
    }
  }

  return [...out];
}

/**
 * The caller's roles plus their adjacent titles — the widened set
 * `expand_boards` matches against, where widening is free.
 */
export function widenRoles(roles: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const role of [...roles, ...adjacentRoles(roles)]) {
    const key = baseTitle(role);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(role);
  }
  return out;
}
