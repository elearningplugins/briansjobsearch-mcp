import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";

import { rolePlaceWords, titleMatches } from "../src/core/expandBoards.js";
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
  ["TPM", "TPM, Payments"],
  ["admin assistant", "Administrative Assistant"],
  ["Administrative Assistant", "Admin Assistant"],
  ["system admin", "Systems Administrator"],
  ["ops manager", "Operations Manager"],
  ["customer service rep", "Customer Service Representative"],
  ["CSR", "Customer Service Representative"],
  ["PM", "Project Manager"],
  ["PM", "Program Manager"],
  ["AP Specialist", "Accounts Payable Specialist"],
  ["accounts payable specialist", "AP Specialist"],
  ["AR Clerk", "Accounts Receivable Clerk"],
  ["PR Manager", "Public Relations Manager"],
  ["BA", "Business Analyst"],
  ["SME", "Subject Matter Expert"],
  ["TAM", "Technical Account Manager"],
  ["cyber security analyst", "Cybersecurity Analyst"],
  ["Cybersecurity Engineer", "Cyber Security Engineer"],
  [".NET Developer", "Dot Net Developer"],
  ["dotnet developer", "Senior .NET Developer"],
  ["ServiceNow Developer", "Service Now Developer"],
  ["Power BI Developer", "PowerBI Developer"],
  ["Presales Engineer", "Pre-Sales Engineer"],
  ["Healthcare Analyst", "Health Care Analyst"],
  ["co ordinator", "Project Coordinator"],
  ["Salesforce Administrator", "Sales Force Admin"],
  ["React.js Developer", "React Developer"],
  ["ReactJS Developer", "React Developer"],
  ["Node.js Engineer", "NodeJS Engineer"],
  ["datascientist", "Data Scientist"],
  ["Data Scientist", "DataScientist"],
  ["supply chain analyst", "Supplychain Analyst"],
  ["AIML Engineer", "ML Engineer"],
  ["uiux designer", "UX Designer"],
  ["Programme Manager", "Program Manager"],
  ["Program Manager", "Programme Manager"],
  ["Data Modelling", "Data Modeling Engineer"],
  ["Organisational Development Lead", "Organizational Development Lead"],
  ["Fulfillment Associate", "Fulfilment Associate"],
  ["Paediatric Nurse", "Pediatric Nurse"],
  ["Behavioral Therapist", "Behavioural Therapist"],
  ["Centre Manager", "Center Manager"],
  ["Waitress", "Waiter"],
  ["Waiter", "Restaurant Server"],
  ["Draftsman", "Drafter"],
  ["Stewardess", "Flight Attendant"],
  ["cheif of staff", "Chief of Staff"],
  ["costumer service", "Customer Service Representative"],
  ["jounir developer", "Junior Developer"],
  ["manegment consultant", "Management Consultant"],
  ["principle engineer", "Principal Engineer"],
  ["restraunt manager", "Restaurant Manager"],
  ["\u{1d5d8}\u{1d5fb}\u{1d5f4}\u{1d5f6}\u{1d5fb}\u{1d5f2}\u{1d5f2}\u{1d5ff}", "Engineer"],
  ["Software Engineer", "\uff33\uff4f\uff46\uff54\uff57\uff41\uff52\uff45 Engineer"],
  ["D\u00e9veloppeur", "Developpeur"],
  ["\u2060Case Management Specialist", "Case Management Specialist"],
  ["Soft\u00adware Engineer", "Software Engineer"],
  ["SDE2", "SDE 2"],
  ["sde-1", "SDE1"],
  ["Software Developer Intern", "Software Development Intern"],
  ["Product Management Intern", "Product Manager Intern"],
  ["Data Scientist Intern", "Data Science Intern"],
  ["Engineering Intern", "Engineer Intern"],
  ["Software Engineering Internship", "Software Engineer Intern"],
  ["Finance Intern", "Finance Internship"],
  ["Data Science", "Data Scientist"],
  ["Prompt Engineering", "Prompt Engineer"],
  ["Web Development", "Web Developer"],
  ["Graphic Design", "Graphic Designer"],
  ["Data Analytics", "Data Analyst"],
  ["Vendor Management", "Vendor Manager"],
  ["Data Annotation", "Data Annotator"],
  ["Automation Testing", "Test Automation Engineer"],
  ["Manual Testing", "Manual Tester"],
  ["Lab Technician", "Laboratory Technician"],
  ["Laboratory Technician", "Lab Tech"],
  ["Tech Lead", "Technical Lead"],
  ["Technical Support", "Tech Support Specialist"],
  ["Website Designer", "Web Designer"],
  ["Architectural Designer", "Architecture Designer"],
  ["Financial Operations", "Finance Operations Analyst"],
  ["Customer Support Specialist", "Customer Service Specialist"],
  ["Customer Service Manager", "Customer Support Manager"],
  ["Customer Support Representative", "Customer Service Representative"],
  ["Java Developer", "Java Engineer"],
  ["Node.js Engineer", "Node.js Developer"],
  ["Business Intelligence Developer", "BI Engineer"],
  ["Agentic AI", "AI Agent Engineer"],
  ["Director of Operations", "Director of Business Operations"],
  ["Director of Operations", "Director of Sales Operations"],
  ["Operations Manager", "Manager, Business Operations"],
  ["Cybersecurity Analyst", "Information Security Analyst"],
  ["Cybersecurity Analyst", "Cyber Security Analyst"],
  ["Information Security Analyst", "Cybersecurity Analyst"],
  ["GRC Analyst", "Governance, Risk and Compliance Analyst"],
  ["GRC Analyst", "Governance Risk & Compliance Analyst"],
  ["Governance Risk and Compliance Analyst", "GRC Analyst"],
  ["Business Analyst", "Senior BA"],
  ["QA Engineer", "QA/QC Engineer"],
  ["Registered Nurse", "Charge Nurse/RN"],
  ["Accounts Payable Specialist", "Senior Specialist/AP"],
  ["cloud engineer usa", "Cloud Engineer"],
  ["data analyst united states", "Data Analyst"],
  ["software engineer uk", "Software Engineer"],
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
  ["Data Scientist", "Data Analyst"],
  ["Marketing Manager", "Market Manager"],
  ["Sales Manager", "Sales Engineer"],
  ["Waiter", "Linux Server Administrator"],
  ["Administrator", "Administrative Assistant"],
  ["Ops Manager", "DevOps Manager"],
  ["Care Manager", "Healthcare Manager"],
  ["Technical Program Manager", "TPM, Payments"],
  ["Data Scientist", "Database Scientist"],
  ["Sales Engineer", "Business Developer, Sales"],
  ["Mechanical Engineer", "Mechanical Developer"],
  ["Data Scientist", "Data Science Manager"],
  ["Insurance Agent", "Agentic AI Engineer"],
  // Two real words one letter apart are two jobs, never a typo of each other.
  ["Sensor Engineer", "Senior Engineer"],
  ["Technical Writer", "Technical Waiter"],
  ["Waiter", "Writer"],
  ["Patent Specialist", "Patient Specialist"],
  ["Patient Specialist", "Patent Specialist"],
  ["Banking Associate", "Baking Associate"],
  ["Baking Associate", "Banking Associate"],
  ["Truck Driver", "Truck Diver"],
  ["Painter", "Printer Technician"],
];

for (const [role, title] of SAME_JOB) {
  test(`"${role}" finds "${title}"`, () => assert.equal(matches(role, title), true));
}
/** Different jobs that only the search as typed keeps apart, since widening already adds the neighbouring titles on purpose. */
const DIFFERENT_AS_TYPED: Array<[string, string]> = [
  ["Frontend Developer", "Backend Developer"],
  ["Senior Software Engineer", "Software Engineer"],
  ["Java Developer", "JavaScript Engineer"],
  ["C Developer", "C# Developer"],
  ["Senior Software Engineer", "Sensor Software Engineer"],
  ["Business Analyst", "Vendedor - Salvador/BA"],
  ["Business Analyst", "Assistente Administrativo - Feira de Santana/BA"],
];

for (const [role, title] of DIFFERENT_AS_TYPED) {
  test(`"${role}" as typed does not find "${title}"`, () => assert.equal(titleMatches(title, [role]), false));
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
  assert.deepEqual(roleSpellings("TPM"), ["tpm", "technical program manager", "technical product manager"]);
  assert.deepEqual(roleSpellings("AI/ML Engineer").sort(), ["ai engineer", "ml engineer"]);
  assert.deepEqual(roleSpellings("Customer Success Manager"), ["csm", "customer success manager"]);
});

test("matcher-only alternatives never change widening, so a Sales Engineer is not widened to developer titles", () => {
  assert.deepEqual(
    widenRoles(["Sales Engineer"], "near"),
    widenRoles(["Sales Engineer"], "near").filter((role) => !/developer/i.test(role)),
  );
  assert.ok(!widenRoles(["Data Science"], "near").includes("Software Engineer"));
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

test("property: adding a plain word to a search only ever narrows what it finds, as a directional test in CheckList's sense", () => {
  const postings = [...BASE_TITLES, ...SAME_JOB.map(([, title]) => title), ...DIFFERENT_JOB.map(([, title]) => title)];
  const extra = fc.constantFrom("Remote", "Payments", "Cloud", "Platform", "Healthcare", "Staff", "Contract");
  fc.assert(
    fc.property(fc.constantFrom(...BASE_TITLES, ...SAME_JOB.map(([role]) => role)), extra, (role, word) => {
      for (const posting of postings) {
        if (titleMatches(posting, [`${role} ${word}`]))
          assert.equal(titleMatches(posting, [role]), true, `${role} + ${word}: ${posting}`);
      }
    }),
    { numRuns: 200 },
  );
});

test("words that name built-in object properties are ordinary title words", () => {
  for (const word of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"]) {
    assert.equal(titleMatches(`Senior ${word} Engineer`, [`${word} engineer`]), true, word);
    assert.equal(titleMatches("Software Engineer", [word]), false, word);
  }
});

/** End-to-end test 2026-12-24, bug 10: titles a sweep's default broad widening should reach. */
const RELATED_BROADLY: Array<[string, string]> = [
  ["cybersecurity analyst", "SOC Analyst"],
  ["cybersecurity analyst", "Security Analyst"],
  ["copywriter", "Content Writer"],
  [".net developer", "C# Developer"],
  ["c# developer", ".NET Developer"],
];

for (const [role, title] of RELATED_BROADLY) {
  test(`"${role}" widened broadly finds "${title}"`, () =>
    assert.equal(titleMatches(title, widenRoles([role], "broad")), true));
}

test("a country typed into the title box is named as a place", () => {
  assert.deepEqual(rolePlaceWords(["cloud engineer usa", "QA Engineer", "data analyst United States"]), [
    "usa",
    "united states",
  ]);
  assert.deepEqual(rolePlaceWords(["USA"]), [], "a role that is only a place is left alone");
});

test("a sales engineer posting matches only a search that mentions sales", () => {
  assert.equal(titleMatches("Regional Sales Engineer, Platform", widenRoles(["software engineer"], "broad")), false);
  assert.equal(titleMatches("Sales Engineer, Platform", ["platform engineer"]), false);
  assert.equal(titleMatches("Senior Sales Engineer", widenRoles(["sales engineer"], "broad")), true);
  assert.equal(titleMatches("Sales Engineer", widenRoles(["presales engineer"], "broad")), true);
  assert.equal(titleMatches("Software Engineer, Sales Platform", ["software engineer"]), true);
  assert.equal(titleMatches("Sales Engineer", ["engineer"]), true, "a bare engineer search still finds one");
  assert.equal(titleMatches("Sales Engineer", ["sale engineer"]), true);
});

/** Review of the end-to-end fixes: a title naming two jobs lost the one that is not sales. */
test("a title that names another job beside sales engineer still matches that job", () => {
  assert.equal(titleMatches("Solutions Architect / Sales Engineer", ["solutions engineer"]), true);
  assert.equal(titleMatches("Solutions Engineer | Sales Engineer", ["solutions engineer"]), true);
  assert.equal(titleMatches("Sales Engineer - Platform", ["platform engineer"]), false);
});

/** Review of the end-to-end fixes: "cloud engineer philippines" found nothing and said nothing. */
test("more countries typed into the title box are read as places", () => {
  for (const place of ["philippines", "singapore", "brazil", "mexico", "japan", "poland", "netherlands", "uae"]) {
    assert.equal(titleMatches("Cloud Engineer", [`cloud engineer ${place}`]), true, place);
    assert.deepEqual(rolePlaceWords([`cloud engineer ${place}`]), [place]);
  }
  assert.deepEqual(rolePlaceWords(["data analyst new zealand", "qa engineer south africa"]), [
    "new zealand",
    "south africa",
  ]);
  assert.equal(titleMatches("Data Analyst", ["data analyst new zealand"]), true);
  assert.equal(titleMatches("Cloud Engineer", ["cloud engineer united arab emirates"]), true);
  assert.deepEqual(rolePlaceWords(["cloud engineer united arab emirates"]), ["united arab emirates"]);
});
