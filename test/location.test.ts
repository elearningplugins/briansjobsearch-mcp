import test from "node:test";
import assert from "node:assert/strict";

import {
  parseLocation,
  locationLabel,
  flagFor,
  classifyWorkplace,
  countryFromAlpha2,
  remoteForWorkplace,
  locationJudge,
} from "../src/core/location.js";

/**
 * A sweep of 391 QA postings produced 253 distinct location strings. Every case
 * below is taken from it.
 */

test("one office spelled five ways reads as one place", () => {
  const forms = ["Bengaluru, Karnataka, India", "Bengaluru, KA, in", "Bangalore, India", "IN - Bangalore, India"];
  const labels = new Set(forms.map((f) => locationLabel(f)));
  assert.deepEqual([...labels], ["🇮🇳 Bengaluru, India"], "all four collapse");
});

test("a US state is normalised and kept, because readers expect it", () => {
  assert.equal(locationLabel("Alexandria, Virginia, United States"), "🇺🇸 Alexandria, VA, United States");
  assert.equal(locationLabel("San Jose, CA, us"), "🇺🇸 San Jose, CA, United States");
  // "Austin, TX" names no country, and the state is the tell.
  assert.equal(locationLabel("Austin, TX"), "🇺🇸 Austin, TX, United States");
});

test("a region outside the US is parsed but not printed", () => {
  // Printing it is what made one place read three ways; the data keeps it.
  const parsed = parseLocation("Bengaluru, Karnataka, India");
  assert.equal(parsed.region, "Karnataka", "still parsed");
  assert.equal(parsed.display, "Bengaluru, India", "not printed");
});

test("remoteness is separated from geography", () => {
  assert.equal(locationLabel("US, Remote"), "Remote · 🇺🇸 United States");
  assert.equal(locationLabel("Remote - United States"), "Remote · 🇺🇸 United States");
  assert.equal(locationLabel("São Paulo / Remote"), "Remote · 🇧🇷 São Paulo, Brazil");
  assert.equal(locationLabel("Remote"), "Remote");
  assert.equal(parseLocation("US, Remote").remote, true);
  assert.equal(parseLocation("Austin, TX").remote, false);
});

test("a posting flagged remote says so even when its location does not", () => {
  // The board's own flag and the location text disagree constantly.
  assert.equal(locationLabel("Palo Alto, CA", true), "Remote · 🇺🇸 Palo Alto, CA, United States");
});

test("an office suffix is about the company, not the place", () => {
  assert.equal(locationLabel("Kyiv Office"), "🇺🇦 Kyiv, Ukraine");
  assert.equal(locationLabel("Sofia Office"), "🇧🇬 Sofia, Bulgaria");
  assert.equal(locationLabel("Branch HQ"), "Branch");
});

test("a value that names no place is passed through untouched", () => {
  // Inventing a location is worse than showing what the employer wrote.
  assert.equal(locationLabel("2 Locations"), "2 Locations");
  assert.equal(locationLabel("Worldwide"), "Worldwide");
  assert.equal(locationLabel("Bulgaria, Lithuania, Poland , Romania").length > 0, true);
  assert.equal(locationLabel(""), "");
  assert.equal(locationLabel(null), "");
});

test("an unparseable string survives as itself", () => {
  const odd = "Pangyo (Software Dream Center), South Korea";
  assert.match(locationLabel(odd), /Pangyo/, "the city is kept even with the parenthetical");
  assert.match(locationLabel(odd), /South Korea/);
});

test("the flag is derived from the country, not stored per country", () => {
  // Regional indicator letters: a country added to the code map gets its flag
  // with no second table to keep in step.
  assert.equal(flagFor("United States"), "🇺🇸");
  assert.equal(flagFor("India"), "🇮🇳");
  assert.equal(flagFor("Ukraine"), "🇺🇦");
  assert.equal(flagFor(null), "", "no country, no flag");
  assert.equal(flagFor("Atlantis"), "", "and no guess for one we do not know");
});

test("a country named only at the front is still a country", () => {
  // "India - Bengaluru" and "PER - Lahore" put it before the city.
  assert.equal(locationLabel("India - Bengaluru"), "🇮🇳 Bengaluru, India");
  assert.equal(locationLabel("IN - Bangalore, India"), "🇮🇳 Bengaluru, India");
});

test("a city whose country is not in doubt fills the gap", () => {
  // 129 of 332 postings named a city and no country, so most rows had no flag.
  assert.equal(locationLabel("London"), "🇬🇧 London, United Kingdom");
  assert.equal(locationLabel("Sofia"), "🇧🇬 Sofia, Bulgaria");
  assert.equal(locationLabel("Kyiv Office"), "🇺🇦 Kyiv, Ukraine");
});

test("the city guess never overrides what the posting said", () => {
  // Only ever fills a gap. If the board named a country, that country stands.
  assert.equal(parseLocation("Santiago, Spain").country, "Spain");
  assert.equal(parseLocation("Santiago").country, "Chile", "and only then is the city consulted");
});

test("an ambiguous city gets no flag rather than a wrong one", () => {
  // There is a Birmingham and a Cambridge on two continents. A wrong flag on a
  // real job is worse than none.
  assert.equal(parseLocation("Birmingham").country, null);
  assert.equal(parseLocation("Cambridge").flag, "");
});

test("a US city named on its own is still American", () => {
  // Boards write the city alone constantly, and without this most US rows carry
  // no flag — which is the one thing a reader scans for first.
  for (const city of ["San Francisco", "Chicago", "Dallas", "Seattle", "Boston", "Denver"]) {
    const parsed = parseLocation(city);
    assert.equal(parsed.country, "United States", `${city} is in the US`);
    assert.equal(parsed.flag, "🇺🇸");
  }
  assert.equal(locationLabel("San Francisco"), "🇺🇸 San Francisco, United States");
});

test("a city with its state still reads as one place", () => {
  assert.equal(locationLabel("Chicago, IL"), "🇺🇸 Chicago, IL, United States");
  assert.equal(locationLabel("Dallas, Texas, United States"), "🇺🇸 Dallas, TX, United States");
  // The same city, three ways a board might write it, all one label bar the state.
  assert.equal(parseLocation("Seattle").country, parseLocation("Seattle, WA").country);
});

test("countries named alone carry their flag", () => {
  for (const [country, flag] of [
    ["Ukraine", "🇺🇦"],
    ["Poland", "🇵🇱"],
    ["Ireland", "🇮🇪"],
    ["Brazil", "🇧🇷"],
    ["Canada", "🇨🇦"],
    ["Japan", "🇯🇵"],
  ] as const) {
    assert.equal(locationLabel(country), `${flag} ${country}`);
  }
});

test("the flag sits on the place, not on the word Remote", () => {
  // "🇵🇭 Remote · Philippines" attaches a country to the working arrangement.
  assert.equal(locationLabel("Philippines", true), "Remote · 🇵🇭 Philippines");
  assert.equal(locationLabel("US, Remote"), "Remote · 🇺🇸 United States");
  assert.equal(locationLabel("Austin, TX"), "🇺🇸 Austin, TX, United States");
  assert.equal(locationLabel("Remote", true), "Remote", "nowhere named, nothing to flag");
});

test("several US offices in one string share one flag", () => {
  assert.equal(
    locationLabel("New York, NY; Pittsburgh, PA; Seattle, WA"),
    "🇺🇸 New York, NY · Pittsburgh, PA · Seattle, WA, United States",
  );
  assert.equal(locationLabel("Chicago, IL or New York City, NY"), "🇺🇸 Chicago, IL · New York City, NY, United States");
});

test("a multi-office string gets no flag when one segment has no country", () => {
  assert.equal(
    locationLabel("New York, NY or EMEA"),
    "New York, NY, United States · EMEA",
    "one unknown segment means no shared flag",
  );
});

test("a remote alternative does not print Remote twice", () => {
  assert.equal(locationLabel("Remote or New York, NY"), "Remote · 🇺🇸 New York, NY, United States");
  assert.equal(
    locationLabel("Remote or New York, NY or EMEA"),
    "Remote · New York, NY, United States · EMEA",
    "remote-only segments stay out of mixed-country fallbacks too",
  );
});

test("a location written country-first is read that way", () => {
  // Workday orders its locations largest-first, the reverse of every other
  // board. Read from the tail, the country was never found and the city became
  // the region and was then dropped: "US, Texas, Angleton" printed as
  // "US, Texas", with the city and the flag both thrown away.
  assert.equal(locationLabel("US, Texas, Angleton"), "🇺🇸 Angleton, TX, United States");
  assert.equal(locationLabel("United States, Ohio, Holland"), "🇺🇸 Holland, OH, United States");
  assert.equal(locationLabel("United States, Arizona, Yuma"), "🇺🇸 Yuma, AZ, United States");
});

test("city-first locations are unchanged by the country-first path", () => {
  // A leading code that is also a state is left alone: "CA" and "IN" lead far
  // more American addresses than they do Canadian or Indian ones.
  assert.equal(locationLabel("Austin, TX"), "🇺🇸 Austin, TX, United States");
  assert.equal(locationLabel("Palo Alto, CA"), "🇺🇸 Palo Alto, CA, United States");
  assert.equal(locationLabel("Ontario, CA"), "🇺🇸 Ontario, CA, United States");
  assert.equal(locationLabel("Bengaluru, KA, in"), "🇮🇳 Bengaluru, India");
  assert.equal(locationLabel("IN - Bangalore, India"), "🇮🇳 Bengaluru, India");
});

test("countries seen on live boards carry their flag", () => {
  // Unmapped, these lost the country from the display as well as the flag:
  // "Marsa, Malta" printed as "Marsa".
  assert.equal(locationLabel("Riyadh, Riyadh, Saudi Arabia"), "🇸🇦 Riyadh, Saudi Arabia");
  assert.equal(locationLabel("Marsa, Malta"), "🇲🇹 Marsa, Malta");
  assert.equal(locationLabel("Zagreb, Croatia"), "🇭🇷 Zagreb, Croatia");
});

test("Georgia the country is distinguished from the US state", () => {
  assert.equal(locationLabel("Tbilisi, Georgia"), "🇬🇪 Tbilisi, Georgia");
  assert.equal(locationLabel("Georgia, Tbilisi"), "🇬🇪 Tbilisi, Georgia");
  assert.equal(locationLabel("Batumi, Georgia"), "🇬🇪 Batumi, Georgia");
  assert.equal(locationLabel("Georgia, Batumi"), "🇬🇪 Batumi, Georgia");
  assert.equal(locationLabel("Kutaisi, Georgia"), "🇬🇪 Kutaisi, Georgia");
  assert.equal(locationLabel("Georgia, Kutaisi"), "🇬🇪 Kutaisi, Georgia");
  assert.equal(locationLabel("Atlanta, Georgia"), "🇺🇸 Atlanta, GA, United States");
  assert.equal(locationLabel("United States, Georgia, Atlanta"), "🇺🇸 Atlanta, GA, United States");
});

test("a stated workplace type is believed, and hybrid is not remote", () => {
  // Every reader collapsed this to a boolean, so "Hybrid" was indistinguishable
  // from five days in the office — and the readers disagreed, two of them
  // counting hybrid as remote and the rest not.
  assert.equal(classifyWorkplace("Hybrid"), "hybrid");
  assert.equal(classifyWorkplace("Remote"), "remote");
  assert.equal(classifyWorkplace("onsite"), "onsite");
  assert.equal(classifyWorkplace("ON_SITE"), "onsite");
  // Boards write this exact phrase, and it means hybrid.
  assert.equal(classifyWorkplace("Hybrid Remote"), "hybrid");
});

test("an unstated workplace is read from the text, and silence stays silent", () => {
  assert.equal(classifyWorkplace(null, "Sydney Office"), null, "most boards publish no field");
  assert.equal(classifyWorkplace(null, "Remote - United States"), "remote");
  assert.equal(classifyWorkplace(null, "Chicago (Hybrid)"), "hybrid");
  assert.equal(classifyWorkplace(null, "On-site - Remote equipment lab"), "onsite");
  assert.equal(classifyWorkplace(null, "In person - Austin"), "onsite");
});

test("remote flags agree with known workplace classifications and preserve unknown flags", () => {
  assert.equal(remoteForWorkplace("hybrid", true), false);
  assert.equal(remoteForWorkplace("onsite", true), false);
  assert.equal(remoteForWorkplace("remote", false), true);
  assert.equal(remoteForWorkplace(null, true), true);
  assert.equal(remoteForWorkplace(null, false), false);
  assert.equal(remoteForWorkplace(undefined, true), true);
});
test("a lower-case country code is not read as a US state", () => {
  // "id" is Indonesia and Idaho, "ca" is Canada and California. Case decides:
  // American boards capitalise the state, and the boards that append an ISO
  // country code do not. Every one of these used to come back United States,
  // putting a US flag on a job in Jakarta.
  assert.equal(locationLabel("Jakarta, id"), "🇮🇩 Jakarta, Indonesia");
  assert.equal(locationLabel("Toronto, ca"), "🇨🇦 Toronto, Canada");
  assert.equal(locationLabel("Berlin, de"), "🇩🇪 Berlin, Germany");
  assert.equal(locationLabel("Delhi, in"), "🇮🇳 Delhi, India");
});

test("a capitalised state code still reads as American", () => {
  assert.equal(locationLabel("Palo Alto, CA"), "🇺🇸 Palo Alto, CA, United States");
  assert.equal(locationLabel("Boise, ID"), "🇺🇸 Boise, ID, United States");
  // An all-lower-case string gives no signal at all, so the American reading
  // stays: the board has simply lower-cased everything.
  assert.equal(locationLabel("sacramento, ca"), "🇺🇸 Sacramento, CA, United States");
});

test("the location gaps a live report exposed", () => {
  // Each of these lost the country from the printed text as well as the flag.
  assert.equal(locationLabel("Ho Chi Minh, Viet Nam"), "🇻🇳 Ho Chi Minh, Vietnam");
  assert.equal(locationLabel("Kathmandu, Bagmati Province, Nepal"), "🇳🇵 Kathmandu, Nepal");
  // A trailing ZIP meant the country was never the last segment.
  assert.equal(locationLabel("Fort Worth, TX, USA, 76177"), "🇺🇸 Fort Worth, TX, United States");
  // The country separated by a space rather than a comma.
  assert.equal(locationLabel("Wichita, KS USA"), "🇺🇸 Wichita, KS, United States");
  // A neighbourhood before its city: the gazetteer knows the second part.
  assert.equal(locationLabel("Guindy, Chennai"), "🇮🇳 Guindy, India");
});

test("an ISO code names a country, so a flag needs no gazetteer entry", () => {
  assert.equal(countryFromAlpha2("AU"), "Australia");
  assert.equal(countryFromAlpha2("us"), "United States");
  assert.equal(countryFromAlpha2("ZZ"), null);
  assert.equal(countryFromAlpha2(null), null);
});

test("remoteness is said once, not twice", () => {
  // SmartRecruiters gave BlueAlly's posting the city "Remote, REMOTE, us".
  // Only the first word was stripped, so "REMOTE" survived as the city and the
  // card read "Remote · REMOTE, United States".
  assert.equal(locationLabel("Remote, REMOTE, us"), "Remote · 🇺🇸 United States");
  assert.equal(locationLabel("REMOTE, United States"), "Remote · 🇺🇸 United States");
  // A real place beside the word still survives it.
  assert.equal(locationLabel("Remote, Bengaluru, in"), "Remote · 🇮🇳 Bengaluru, India");
  assert.equal(locationLabel("Remote"), "Remote");
});

test("optional office visits and onboarding preserve remote wording", () => {
  for (const text of [
    "Remote (optional onsite attendance)",
    "Remote with in-person onboarding",
    "Remote / optional in-office days",
    "Remote (onsite attendance is optional)",
    "Remote with onboarding in person",
  ])
    assert.equal(classifyWorkplace(null, text), "remote", text);
  assert.equal(classifyWorkplace(null, "Chicago (optional onsite attendance)"), null);
  assert.equal(classifyWorkplace(null, "Remote equipment lab - On-site"), "onsite");
  assert.equal(classifyWorkplace(null, "Remote with required in-office days"), "onsite");
  assert.equal(classifyWorkplace(null, "Hybrid Remote with optional onsite onboarding"), "hybrid");
  assert.equal(classifyWorkplace("TELECOMMUTE", "On-site onboarding"), "remote");
  assert.equal(classifyWorkplace("OnSite", "Remote with optional onsite attendance"), "onsite");
});

/** Review of the end-to-end fixes: a state code after a US city read as Israel or Morocco, and alternatives in parentheses read as one place. */
test("three-part US locations and parenthesised alternatives keep their country", () => {
  assert.equal(parseLocation("Chicago, Chicago, IL").country, "United States");
  assert.equal(parseLocation("Chicago, Chicago, IL").region, "IL");
  assert.equal(parseLocation("Springfield, Springfield, IL").country, "United States");
  assert.equal(parseLocation("US, Boston, MA").country, "United States");
  assert.equal(parseLocation("US, Boston, MA").city, "Boston");
  assert.equal(parseLocation("US, Boston, MA").region, "MA");
  assert.equal(parseLocation("Tel Aviv, Tel Aviv, IL").country, "Israel");
  assert.equal(parseLocation("Remote (United States | Canada)").country, null);
  assert.equal(parseLocation("Remote (United States | Canada)").remote, true);
});

test("a remote search that names a country judges by that country", () => {
  const judge = locationJudge("Remote, US");
  assert.ok(judge);
  assert.equal(judge("Remote - India", true), "abroad");
  assert.equal(judge("Austin, TX", false), "match");
  assert.equal(judge("Remote (United States | Canada)", true), "match");
  assert.equal(locationJudge("Remote"), null);
});

test("a state code with no city to back a foreign reading is never surely abroad", () => {
  const judge = locationJudge("US")!;
  for (const raw of [
    "Springfield, Sangamon, IL",
    "Peoria, Peoria County, IL",
    "Wilmington, New Castle, DE",
    "Boise, Ada, ID",
    "Remote, USA | Remote, Canada",
  ]) {
    assert.notEqual(judge(raw, false), "abroad", raw);
  }
  for (const raw of ["Tel Aviv, Tel Aviv, IL", "Berlin, DE", "Pune, IN", "Remote (India)", "Toronto, ON, Canada"]) {
    assert.equal(judge(raw, false), "abroad", raw);
  }
});

/** Review of the end-to-end fixes: a province code before "CA", and a remote part beside a country, let Canadian and Polish jobs into US sweeps. */
test("a province before CA is Canada, and a remote part takes the country beside it", () => {
  const judge = locationJudge("US")!;
  for (const raw of ["Calgary, AB, CA", "Halifax, NS, CA", "Regina, SK, CA", "Poland | Remote", "Remote | Poland"]) {
    assert.equal(judge(raw, false), "abroad", raw);
  }
  assert.equal(judge("Remote | Austin, TX", true), "match");
  assert.equal(parseLocation("Poland | Remote").display, "Poland");
});
