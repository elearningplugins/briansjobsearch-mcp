import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";

import { titleMatches } from "../src/core/expandBoards.js";
import { widenRoles } from "../src/core/roleSynonyms.js";
import { normalizeTitle, roleSpellings, typoOf } from "../src/core/titleEquivalents.js";

/** A job is found however its title is spelled: pairs from the site's own searches, the guards on typo tolerance, and invariance properties in the manner of CheckList. */

const matches = (role: string, title: string) => titleMatches(title, widenRoles([role], "near"));

/** [search as typed, posting title] pairs seen in the site's searches, abbreviated one way and spelled out the other, or misspelled. */
const SAME_JOB: Array<[string, string]> = [
  ["ML Engineer", "Machine Learning Engineer"],
  ["Machine Learning Engineer", "Senior ML Engineer"],
  ["machine leaning engineer", "Machine Learning Engineer"],
  ["mechine learning engineer", "ML Engineer"],
  ["AI Engineer", "Artificial Intelligence Engineer"],
  ["AI/ML Engineer", "Machine Learning Engineer"],
  ["AI/ML Engineer", "AI Engineer"],
  ["Gen AI Engineer", "Generative AI Engineer"],
  ["LLM Engineer", "Large Language Model Engineer"],
  ["QA", "Quality Assurance Specialist"],
  ["Quality Assurance", "QA Analyst"],
  ["QA Manager", "Manager, Quality Assurance"],
  ["HR", "Human Resources Generalist"],
  ["Human Resources Manager", "HR Manager"],
  ["HRBP", "Human Resources Business Partner"],
  ["HR Business Partner", "Sr. HRBP"],
  ["SDE", "Software Development Engineer II"],
  ["SDE Intern", "Software Development Engineer Intern"],
  ["SDET", "Software Development Engineer in Test"],
  ["Software Engineer", "Software Development Engineer"],
  ["Engineer", "Site Reliability Engineer"],
  ["BI Analyst", "Business Intelligence Analyst"],
  ["Business Intelligence Developer", "BI Developer"],
  ["SRE", "Site Reliability Engineer"],
  ["Site Reliability Engineer", "Senior SRE"],
  ["SDR", "Sales Development Representative"],
  ["BDR", "Business Development Representative"],
  ["buisness development representative", "Business Development Representative"],
  ["VP Marketing", "Vice President, Marketing"],
  ["Vice President of Sales", "VP, Sales"],
  ["CSM", "Customer Success Manager"],
  ["Customer Success Manager", "Manager, Customer Success"],
  ["PMM", "Product Marketing Manager"],
  ["GTM Engineer", "Go-to-Market Engineer"],
  ["TPM", "Technical Program Manager"],
  ["TPM", "Technical Product Manager"],
  ["CTO", "Chief Technology Officer"],
  ["CFO", "Chief Financial Officer"],
  ["CISO", "Chief Information Security Officer"],
  ["COO", "Chief Operating Officer"],
  ["CMO", "Chief Marketing Officer"],
  ["UX Designer", "User Experience Designer"],
  ["UI/UX Designer", "UX Designer"],
  ["UI/UX Designer", "Product Designer, UI/UX"],
  ["UX/UI Designer", "UI Designer"],
  ["IT Manager", "Information Technology Manager"],
  ["Information Technology Specialist", "IT Specialist"],
  ["Full Stack Developer", "Fullstack Developer"],
  ["Fullstack Developer", "Full-Stack Developer"],
  ["Full-Stack Engineer", "Full Stack Engineer"],
  ["Front End Developer", "Frontend Developer"],
  ["Frontend Engineer", "Front-End Engineer"],
  ["Back End Developer", "Backend Developer"],
  ["DevOps Engineer", "Dev Ops Engineer"],
  ["Sr Software Engineer", "Senior Software Engineer"],
  ["Senior Data Engineer", "Sr. Data Engineer"],
  ["Jr Developer", "Junior Developer"],
  ["Software Engineer 2", "Software Engineer II"],
  ["Data Analyst II", "Data Analyst 2"],
  ["Director of Operations", "Operations Director"],
  ["software devloper", "Software Developer"],
  ["data analyist", "Data Analyst"],
  ["data anaylst", "Data Analyst"],
  ["project manger", "Project Manager"],
  ["software engnieer", "Software Engineer"],
  ["sofware engineer", "Software Engineer"],
  ["software enginee", "Software Engineer"],
  ["software engineeer", "Software Engineer"],
  ["data anlayst", "Data Analyst"],
  ["software developement engineer", "Software Development Engineer"],
  ["intership", "Software Engineering Internship"],
  ["Data Projects Manager", "Data Project Manager"],
  ["Graphics Designer", "Graphic Designer"],
  ["Data Sciences", "Data Science Manager"],
  ["RN", "Registered Nurse"],
  ["Registered Nurse", "RN - Med Surg"],
  ["NP", "Nurse Practitioner"],
  ["DBA", "Database Administrator"],
  ["SEO Specialist", "Search Engine Optimization Specialist"],
  ["FDE", "Forward Deployed Engineer"],
  ["Software Engineer\u200b", "Software Engineer"],
];

/** Different jobs that share words, an acronym or a near spelling. */
const DIFFERENT_JOB: Array<[string, string]> = [
  ["ML Engineer", "Marketing Manager"],
  ["RevOps", "DevOps Engineer"],
  ["eLearning Developer", "Learning Developer"],
  ["IT Manager", "IT Managed Services Engineer"],
  ["Data Analyst", "Data Engineer"],
  ["Product Manager", "Project Manager"],
  ["Technical Product Manager", "Technical Program Manager"],
  ["Product Designer", "Product Manager"],
  ["QA", "Quantitative Analyst"],
  ["HR Manager", "Hotel Receptionist"],
  ["Software Engineer", "Software Engineering Manager"],
  ["CSM", "Customer Service Representative"],
  ["Frontend Developer", "Backend Developer"],
  ["Senior Software Engineer", "Software Engineer"],
  ["Data Scientist", "Data Analyst"],
  ["Marketing Manager", "Market Manager"],
  ["Sales Manager", "Sales Engineer"],
  ["Operations Manager", "Senior Manager, Human Resources Operations"],
];

for (const [role, title] of SAME_JOB) {
  test(`"${role}" finds "${title}"`, () => assert.equal(matches(role, title), true));
}
for (const [role, title] of DIFFERENT_JOB) {
  test(`"${role}" does not find "${title}"`, () => assert.equal(matches(role, title), false));
}

test("typos are one slip in a word of six letters or more that keeps its first letter, never a changed last letter", () => {
  assert.equal(typoOf("devloper", "developer"), true);
  assert.equal(typoOf("buisness", "business"), true);
  assert.equal(typoOf("enginee", "engineer"), true);
  assert.equal(typoOf("manager", "managed"), false);
  assert.equal(typoOf("revops", "devops"), false);
  assert.equal(typoOf("elearning", "learning"), false);
  assert.equal(typoOf("sales", "scales"), false);
  assert.equal(typoOf("analyst", "analysts"), false);
});

test("a posting keeps its own words beside an acronym, and a search reads both ways", () => {
  assert.equal(normalizeTitle("Site Reliability Engineer", true), "site reliability engineer sre");
  assert.equal(normalizeTitle("Sr. Front-End Developer II"), "senior frontend developer ii");
  assert.deepEqual(roleSpellings("TPM"), ["technical program manager", "technical product manager"]);
  assert.deepEqual(roleSpellings("AI/ML Engineer").sort(), ["ai engineer", "ml engineer"]);
  assert.deepEqual(roleSpellings("Customer Success Manager"), ["csm", "customer success manager"]);
});

test("SDE and a misspelled search widen as their spelled-out forms do", () => {
  assert.ok(widenRoles(["SDE"], "near").includes("Software Engineer"));
  assert.ok(widenRoles(["software devloper"], "near").includes("Software Engineer"));
});

/** Titles to perturb, from the most searched on the site. */
const BASE_TITLES = [
  "Senior Software Engineer",
  "Machine Learning Engineer",
  "Full Stack Developer",
  "Quality Assurance Manager",
  "Human Resources Business Partner",
  "Senior Data Analyst",
  "Front End Engineer",
  "Business Intelligence Analyst",
  "Site Reliability Engineer",
  "User Experience Designer",
  "Customer Success Manager",
  "Product Manager",
];

/** Ways an employer writes the same title, each of which must leave a match standing. */
const REWRITES: Array<[string, (title: string) => string]> = [
  ["upper case", (t) => t.toUpperCase()],
  ["senior as Sr.", (t) => t.replace(/\bSenior\b/, "Sr.")],
  ["hyphenated compounds", (t) => t.replace(/\b(Full|Front|Back) (Stack|End)\b/, "$1-$2")],
  ["joined compounds", (t) => t.replace(/\b(Full|Front|Back) (Stack|End)\b/, "$1$2")],
  ["acronyms", (t) => normalizeTitle(t).toUpperCase()],
  ["manager first", (t) => (/ Manager$/.test(t) ? `Manager, ${t.replace(/ Manager$/, "")}` : t)],
  ["a level after", (t) => `${t} II`],
  ["a location after", (t) => `${t} - Remote (US)`],
];

test("property: rewriting a title the way employers do never loses the match", () => {
  fc.assert(
    fc.property(fc.constantFrom(...BASE_TITLES), fc.subarray(REWRITES, { minLength: 1 }), (title, rewrites) => {
      const posting = rewrites.reduce((text, [, rewrite]) => rewrite(text), title);
      assert.equal(titleMatches(posting, [title]), true, `${rewrites.map(([name]) => name).join(", ")}: ${posting}`);
    }),
    { numRuns: 300 },
  );
});

test("property: one slip of the keyboard in a long search word still finds the title", () => {
  const word = fc.constantFrom("Engineer", "Developer", "Analyst", "Manager", "Designer", "Software", "Business");
  fc.assert(
    fc.property(word, fc.nat(), fc.constantFrom("drop", "swap", "double"), (w, at, slip) => {
      const i = 1 + (at % (w.length - 2));
      const typo =
        slip === "drop"
          ? w.slice(0, i) + w.slice(i + 1)
          : slip === "swap"
            ? w.slice(0, i) + w[i + 1] + w[i] + w.slice(i + 2)
            : w.slice(0, i) + w[i] + w.slice(i);
      assert.equal(titleMatches(`Senior ${w}`, [typo]), true, `${typo} for ${w}`);
    }),
    { numRuns: 300 },
  );
});
