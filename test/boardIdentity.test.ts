import test from "node:test";
import assert from "node:assert/strict";

import fc from "fast-check";

import { nameIsToken, relatedCompany, sameCompany } from "../src/core/boardIdentity.js";

// Each pair is a name searched for and the name the board states about itself, read live for #95 and #88.
const STRANGERS: Array<[string, string]> = [
  ["Amazon", "AudioTronix"],
  ["Hello Starling", "Hitch"],
  ["Hello Heat Pumps", "Hitch"],
  ["British Business Bank", "The British Schools"],
  ["Penguin Random House", "Penguin Academy"],
  ["Corporate Ink", "MIMS Pte Ltd"],
  ["Unity Trust Bank", "UNITY LLC"],
  ["Aviva", "Aviva Family and Children's Services"],
  ["Peoples Partnership", "People's Television"],
  ["Summit One", "Summit Energy"],
  ["The Specialist Works", "SpecialistHQ"],
  ["Geeks for Social Change", "Geeks.Online"],
  ["Software Delsol", "Software"],
  ["Adobe", "Adobe through Magnit"],
  ["Advice Cloud", "Advice"],
  ["Advice Direct Scotland", "Advice"],
  ["Peak PEO", "Peak Physical Therapy - Upstream"],
  ["AKA Case Management", "aka (fka mem protocol)"],
  ["Tai Pawb", "TAI"],
  ["City to Sea", "city"],
];

const SAME: Array<[string, string]> = [
  ["Knight Frank", "Knight Frank MENA"],
  ["Aptitude", "Aptitude Digital"],
  ["Newvision", "New Vision Holdings"],
  ["Remote Va", "Remote VA PH"],
  ["100 Percent", "100percent.healthcare"],
  ["Mtc", "MTC"],
  ["Thoughtbot", "thoughtbot"],
  ["Hunt St", "Hunt St"],
  ["M&G", "M&G Investments"],
  ["Palantir", "Palantir Technologies"],
  ["Embrace Software Inc.", "Embrace Software"],
  ["aka", "aka (fka mem protocol)"],
  ["Peoples Television", "People's Television"],
  ["Ben & Jerry's", "Ben and Jerry's"],
  ["Résidence Angelica", "Residence Angelica"],
];

test("a board that states another company's name is not the company's", () => {
  for (const [asked, stated] of STRANGERS) {
    assert.equal(sameCompany(asked, stated), false, `${asked} is not ${stated}`);
  }
});

test("a board may add a legal form, a region or a broad line of business to the name", () => {
  for (const [asked, stated] of SAME) {
    assert.equal(sameCompany(asked, stated), true, `${asked} is ${stated}`);
    assert.equal(sameCompany(stated, asked), true, `${stated} is ${asked}`);
  }
});

test("two companies that share a first word and differ after it stay apart", () => {
  // Stripping a qualifier from both sides would make these one company.
  assert.equal(sameCompany("Summit Technologies", "Summit Digital"), false);
});

test("a name with nothing left after normalising matches nothing, itself included", () => {
  assert.equal(sameCompany("", ""), false);
  assert.equal(sameCompany("The Inc.", "The Inc."), false);
});

test("property: the rule does not depend on which name is asked for", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 30 }), fc.string({ maxLength: 30 }), (a, b) => {
      assert.equal(sameCompany(a, b), sameCompany(b, a));
    }),
  );
});

test("property: a real name is its own company however it is cased or punctuated", () => {
  fc.assert(
    fc.property(fc.stringMatching(/^[A-Za-z][a-z]{2,8}( [A-Za-z][a-z]{2,8}){0,2}$/), (name) => {
      fc.pre(/[a-z]/i.test(name.replace(/\b(inc|llc|ltd|co|the|and)\b/gi, "")));
      assert.equal(sameCompany(name, name.toUpperCase().replace(/ /g, "-")), true);
    }),
  );
});

test("a name made from the token says nothing the token did not", () => {
  assert.equal(nameIsToken("Second Nature", "second-nature"), true);
  assert.equal(nameIsToken("Numentica", "numentica"), true);
  assert.equal(nameIsToken("AudioTronix", "amazon"), false);
});

test("one company spelled two ways is related, for a board something else vouches for", () => {
  const pairs: Array<[string, string]> = [
    ["Afghanistan International Bank", "AIB"],
    ["Access and Content Limited", "ACL"],
    ["African Center for Equitable Development", "ACED"],
    ["Ahli Bank", "ahlibank SAOG"],
    ["ADL Accounting", "ADL Accountants"],
    ["Access Physical Therapy & Wellness", "AccessPT"],
    ["EKONID", "PERKUMPULAN EKONOMI INDONESIA JERMAN (EKONID)"],
    ["L'Air en Fête", "Air en fête"],
    ["The Assurance Group", "TAG"],
    ["Médecins Sans Frontières India", "MSF"],
  ];
  for (const [a, b] of pairs) assert.equal(relatedCompany(a, b), true, `${a} ~ ${b}`);
});

test("a board with nothing in common is not related, however loosely compared", () => {
  const pairs: Array<[string, string]> = [
    ["Amazon", "AudioTronix"],
    ["adesso", "Iconic Heads GmbH"],
    ["3distica", "Solidify Technical Services LLC"],
    ["Corporate Ink", "MIMS Pte Ltd"],
    ["Ace", "Grace Hospital"],
    ["Summit Energy", "Acme Energy"],
  ];
  for (const [a, b] of pairs) assert.equal(relatedCompany(a, b), false, `${a} is not ${b}`);
});

test("property: whatever is the same company is also related", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 30 }), fc.string({ maxLength: 30 }), (a, b) => {
      if (sameCompany(a, b)) assert.equal(relatedCompany(a, b), true);
      assert.equal(relatedCompany(a, b), relatedCompany(b, a));
    }),
  );
});

// The words the identity rules treat as form, region or line of business, and as joiners; the spec the lists implement.
const QUALIFIER_WORDS = [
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
  "careers",
  "jobs",
];
const JOINER_WORDS = [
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
];

/** A made-up word no list holds, so only the word under test decides. */
const distinctive = fc.stringMatching(/^[bcdfgkmnprstvz][aeiou][bcdfgkmnprstvz][aeiou][bcdfgkmnprstvz]{1,3}$/);

test("property: no trailing qualifier makes a name another company, in either order", () => {
  fc.assert(
    fc.property(distinctive, (name) => {
      for (const qualifier of QUALIFIER_WORDS) {
        assert.equal(sameCompany(`${name} ${qualifier}`, name), true, `${name} ${qualifier}`);
        assert.equal(sameCompany(name, `${name} ${qualifier}`), true, `${name} ${qualifier}`);
      }
    }),
  );
});

test("property: every joiner is skipped when a name is abbreviated", () => {
  fc.assert(
    fc.property(distinctive, distinctive, (first, second) => {
      const initials = `${first[0]}${second[0]}`.toUpperCase();
      for (const joiner of JOINER_WORDS) {
        assert.equal(relatedCompany(`${first} ${joiner} ${second}`, `${initials} Holdings`), true, joiner);
      }
    }),
  );
});

test("each rule that relates two names is needed on its own, whichever name comes first", () => {
  const related: Array<[string, string]> = [
    // Two letters are too few to compare, but the same company spelled with a symbol still is.
    ["MG", "M&G"],
    // Five letters inside the other name, and nothing else in common.
    ["Nexor", "Unexora"],
    // The word that names one company, three letters long, inside the other name.
    ["ADL Accounting", "Kappa ADL"],
    // The naming word is found past a leading qualifier, joiner or legal form.
    ["Group Xylo", "Zeta Xylo"],
    ["The Xylo Works", "Zeta Xylo"],
    ["Inc Xylo", "Zeta Xylo"],
    // A four-letter lead that the other's lead starts with.
    ["Gtco Physical", "Gtcobank Zeta"],
    ["Accesspt Care", "Access Works"],
    // Two-word initials inside the other name.
    ["Access Content", "AC Holdings"],
    // Initials written with dots run together.
    ["Access and Content Limited", "A.C.L."],
    // An apostrophe joins a word rather than splitting it.
    ["O'Brien Works", "Kappa OBrien"],
  ];
  for (const [a, b] of related) {
    assert.equal(relatedCompany(a, b), true, `${a} ~ ${b}`);
    assert.equal(relatedCompany(b, a), true, `${b} ~ ${a}`);
  }
  const unrelated: Array<[string, string]> = [
    ["Guaranty Bank", "GB"],
    ["Nexo", "Unexo"],
    ["Ab Accounting", "Kappa Ab"],
    ["Abc Works", "Abcdef Labs"],
  ];
  for (const [a, b] of unrelated) {
    assert.equal(relatedCompany(a, b), false, `${a} is not ${b}`);
    assert.equal(relatedCompany(b, a), false, `${b} is not ${a}`);
  }
});

test("a name made from the token is recognised however either is punctuated", () => {
  assert.equal(nameIsToken("Second-Nature", "secondnature"), true);
  assert.equal(nameIsToken("SECOND NATURE", "second-nature"), true);
});

test("a legal word joined by a hyphen is shed like one joined by a space", () => {
  // Found by the property above on Windows CI (seed -1198938438): "ltd aaa" against "LTD-AAA".
  assert.equal(sameCompany("ltd aaa", "LTD-AAA"), true);
  assert.equal(sameCompany("Acme Inc", "ACME-INC"), true);
  assert.equal(sameCompany("Summit-Technologies", "Summit Digital"), false);
});
