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
