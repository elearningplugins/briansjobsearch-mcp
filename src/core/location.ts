/**
 * Reads a posting's location string into parts that can be compared.
 *
 * Boards do not agree on anything here. One sweep of 391 QA postings produced
 * **253 distinct location strings**, and Bengaluru alone arrived as five:
 *
 *   "Bengaluru, Karnataka, India"   "Bengaluru, KA, in"   "Bengaluru"
 *   "Bangalore, India"              "IN - Bangalore, India"
 *
 * Remoteness is mixed in with geography ("US, Remote", "São Paulo / Remote",
 * "Remote - United States"), country appears as a name or a two-letter code in
 * either case, and some values are not places at all ("2 Locations",
 * "Worldwide").
 *
 * The rule throughout: never invent. An unrecognised string is returned intact
 * as the display value, because a location we cannot parse is still the one the
 * employer wrote, and guessing at it is worse than showing it.
 */

/** Country names and codes seen on real boards, mapped to one spelling. */
const COUNTRIES = new Map<string, string>([
  ["us", "United States"], ["usa", "United States"], ["u.s.", "United States"],
  ["united states", "United States"], ["united states of america", "United States"],
  ["uk", "United Kingdom"], ["gb", "United Kingdom"], ["united kingdom", "United Kingdom"],
  ["ca", "Canada"], ["can", "Canada"], ["canada", "Canada"],
  ["in", "India"], ["ind", "India"], ["india", "India"],
  ["br", "Brazil"], ["bra", "Brazil"], ["brazil", "Brazil"], ["brasil", "Brazil"],
  ["de", "Germany"], ["deu", "Germany"], ["germany", "Germany"], ["deutschland", "Germany"],
  ["fr", "France"], ["france", "France"],
  ["es", "Spain"], ["spain", "Spain"],
  ["pl", "Poland"], ["poland", "Poland"],
  ["ua", "Ukraine"], ["ukraine", "Ukraine"],
  ["ro", "Romania"], ["romania", "Romania"],
  ["bg", "Bulgaria"], ["bulgaria", "Bulgaria"],
  ["pt", "Portugal"], ["portugal", "Portugal"],
  ["nl", "Netherlands"], ["netherlands", "Netherlands"],
  ["se", "Sweden"], ["sweden", "Sweden"],
  ["ie", "Ireland"], ["ireland", "Ireland"],
  ["au", "Australia"], ["australia", "Australia"],
  ["nz", "New Zealand"], ["new zealand", "New Zealand"],
  ["mx", "Mexico"], ["mexico", "Mexico"],
  ["ar", "Argentina"], ["argentina", "Argentina"],
  ["co", "Colombia"], ["colombia", "Colombia"],
  ["cl", "Chile"], ["chile", "Chile"],
  ["pe", "Peru"], ["peru", "Peru"],
  ["sv", "El Salvador"], ["el salvador", "El Salvador"],
  ["cr", "Costa Rica"], ["costa rica", "Costa Rica"],
  ["ph", "Philippines"], ["philippines", "Philippines"],
  ["sg", "Singapore"], ["singapore", "Singapore"],
  ["jp", "Japan"], ["japan", "Japan"],
  ["kr", "South Korea"], ["south korea", "South Korea"],
  ["cn", "China"], ["china", "China"],
  ["il", "Israel"], ["israel", "Israel"],
  ["za", "South Africa"], ["south africa", "South Africa"],
  ["eg", "Egypt"], ["egypt", "Egypt"],
  ["ng", "Nigeria"], ["nigeria", "Nigeria"],
  ["ke", "Kenya"], ["kenya", "Kenya"],
  ["ae", "United Arab Emirates"], ["uae", "United Arab Emirates"],
  ["qa", "Qatar"], ["qatar", "Qatar"],
  ["th", "Thailand"], ["thailand", "Thailand"],
  ["vn", "Vietnam"], ["vietnam", "Vietnam"],
  ["id", "Indonesia"], ["indonesia", "Indonesia"],
  ["my", "Malaysia"], ["malaysia", "Malaysia"],
  ["tr", "Turkey"], ["turkey", "Turkey"],
  ["it", "Italy"], ["italy", "Italy"],
  ["ch", "Switzerland"], ["switzerland", "Switzerland"],
  ["at", "Austria"], ["austria", "Austria"],
  ["be", "Belgium"], ["belgium", "Belgium"],
  ["dk", "Denmark"], ["denmark", "Denmark"],
  ["no", "Norway"], ["norway", "Norway"],
  ["fi", "Finland"], ["finland", "Finland"],
  ["cz", "Czechia"], ["czechia", "Czechia"], ["czech republic", "Czechia"],
  ["gr", "Greece"], ["greece", "Greece"],
  ["hu", "Hungary"], ["hungary", "Hungary"],
  ["gi", "Gibraltar"], ["gibraltar", "Gibraltar"],
]);

/** US states, so "Virginia" and "VA" sort together. */
const US_STATES = new Map<string, string>([
  ["al","AL"],["alabama","AL"],["ak","AK"],["alaska","AK"],["az","AZ"],["arizona","AZ"],
  ["ar","AR"],["arkansas","AR"],["ca","CA"],["california","CA"],["co","CO"],["colorado","CO"],
  ["ct","CT"],["connecticut","CT"],["de","DE"],["delaware","DE"],["fl","FL"],["florida","FL"],
  ["ga","GA"],["georgia","GA"],["hi","HI"],["hawaii","HI"],["id","ID"],["idaho","ID"],
  ["il","IL"],["illinois","IL"],["in","IN"],["indiana","IN"],["ia","IA"],["iowa","IA"],
  ["ks","KS"],["kansas","KS"],["ky","KY"],["kentucky","KY"],["la","LA"],["louisiana","LA"],
  ["me","ME"],["maine","ME"],["md","MD"],["maryland","MD"],["ma","MA"],["massachusetts","MA"],
  ["mi","MI"],["michigan","MI"],["mn","MN"],["minnesota","MN"],["ms","MS"],["mississippi","MS"],
  ["mo","MO"],["missouri","MO"],["mt","MT"],["montana","MT"],["ne","NE"],["nebraska","NE"],
  ["nv","NV"],["nevada","NV"],["nh","NH"],["new hampshire","NH"],["nj","NJ"],["new jersey","NJ"],
  ["nm","NM"],["new mexico","NM"],["ny","NY"],["new york","NY"],["nc","NC"],["north carolina","NC"],
  ["nd","ND"],["north dakota","ND"],["oh","OH"],["ohio","OH"],["ok","OK"],["oklahoma","OK"],
  ["or","OR"],["oregon","OR"],["pa","PA"],["pennsylvania","PA"],["ri","RI"],["rhode island","RI"],
  ["sc","SC"],["south carolina","SC"],["sd","SD"],["south dakota","SD"],["tn","TN"],["tennessee","TN"],
  ["tx","TX"],["texas","TX"],["ut","UT"],["utah","UT"],["vt","VT"],["vermont","VT"],
  ["va","VA"],["virginia","VA"],["wa","WA"],["washington","WA"],["wv","WV"],["west virginia","WV"],
  ["wi","WI"],["wisconsin","WI"],["wy","WY"],["wyoming","WY"],["dc","DC"],["district of columbia","DC"],
]);

/** Cities boards spell more than one way. Kept short and evidenced. */
const CITY_ALIASES = new Map<string, string>([
  ["bangalore", "Bengaluru"],
  ["bombay", "Mumbai"],
  ["calcutta", "Kolkata"],
  ["madras", "Chennai"],
  ["kyiv", "Kyiv"], ["kiev", "Kyiv"],
  ["gdansk", "Gdańsk"],
  ["krakow", "Kraków"],
  ["sao paulo", "São Paulo"],
]);

const REMOTE_WORDS = /\b(remote|work from home|wfh|telecommute|distributed|anywhere|virtual)\b/i;
/** Values that name no place at all. */
const NON_PLACES = /^(worldwide|global|multiple locations?|\d+\s+locations?|various|flexible|n\/?a|tbd|-)$/i;

export interface ParsedLocation {
  /** What the board said, untouched. */
  raw: string;
  city: string | null;
  /** US state code where the country is the US, otherwise the region as written. */
  region: string | null;
  country: string | null;
  /** The location text itself claims remote. Not the same as a posting's remote flag. */
  remote: boolean;
  /** One consistent line to show: "Bengaluru, India", "Austin, TX, United States". */
  display: string;
}

const title = (s: string) =>
  s.split(/\s+/).map((w) => (w.length > 2 || /^[a-z]/.test(w) ? w[0]!.toUpperCase() + w.slice(1) : w)).join(" ");

export function parseLocation(raw: string | null | undefined): ParsedLocation {
  const original = String(raw ?? "").trim();
  const empty: ParsedLocation = { raw: original, city: null, region: null, country: null, remote: false, display: original };
  if (!original) return { ...empty, display: "" };

  // Remoteness first, so it does not end up parsed as a city.
  const remote = REMOTE_WORDS.test(original);
  let rest = original
    // "Kyiv Office", "Branch HQ", "Sofia Office" name a place with a suffix that
    // is about the company, not the geography.
    .replace(/\s+(office|hq|headquarters|campus|site)\b\.?$/i, "")
    .replace(/\bremote\s*[-–—:]\s*/gi, "")
    .replace(/[-–—/|]\s*remote\b/gi, "")
    .replace(REMOTE_WORDS, "")
    .replace(/\s*[,/|]\s*$/g, "")
    .replace(/^\s*[,/|-]\s*/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();

  if (!rest || NON_PLACES.test(rest)) {
    return { ...empty, remote, display: remote ? "Remote" : original };
  }

  // "IN - Bangalore, India" leads with a country code; drop it rather than read
  // it as a city. Only when what follows still names somewhere.
  rest = rest.replace(/^([a-z]{2})\s*[-–—]\s*(?=\S)/i, (m, code: string) =>
    COUNTRIES.has(code.toLowerCase()) ? "" : m);

  const parts = rest.split(/\s*[,;]\s*/).map((p) => p.trim()).filter(Boolean);
  let country: string | null = null;
  let region: string | null = null;
  let city: string | null = null;

  // A two-letter code can be both a state and a country — CA is California and
  // Canada, IN is Indiana and India, DE is Delaware and Germany. Shape decides:
  // "Palo Alto, CA" is two parts and American convention, while "Bengaluru, KA,
  // in" puts the country third. Reading CA as Canada turned a Palo Alto office
  // into a Canadian one.
  if (parts.length) {
    const last = parts[parts.length - 1]!.toLowerCase();
    const ambiguous = parts.length === 2 && last.length === 2 && US_STATES.has(last);
    if (COUNTRIES.has(last) && !ambiguous) { country = COUNTRIES.get(last)!; parts.pop(); }
  }
  if (parts.length > 1) {
    const mid = parts[parts.length - 1]!.toLowerCase();
    if (country === "United States" && US_STATES.has(mid)) { region = US_STATES.get(mid)!; parts.pop(); }
    else if (!country && US_STATES.has(mid) && parts.length === 2) {
      // "Austin, TX" with no country: American convention, and the state is the tell.
      region = US_STATES.get(mid)!; country = "United States"; parts.pop();
    } else { region = title(parts.pop()!); }
  }
  if (parts.length) {
    const name = parts.join(", ");
    city = CITY_ALIASES.get(name.toLowerCase()) ?? title(name);
  }

  // City and country, plus the US state because American readers expect it.
  // Regions elsewhere are the main reason the same place reads three ways —
  // "Bengaluru, Karnataka, India", "Bengaluru, KA, in" and "Bangalore, India"
  // are one office — so they are parsed and kept but not printed.
  const display =
    [city, country === "United States" ? region : null, country].filter(Boolean).join(", ")
    || (remote ? "Remote" : original);
  return { raw: original, city, region, country, remote, display };
}

/** The one line a report should print for a posting. */
export function locationLabel(raw: string | null | undefined, jobIsRemote = false): string {
  const parsed = parseLocation(raw);
  const where = parsed.display;
  if (parsed.remote || jobIsRemote) return where && where !== "Remote" ? `Remote · ${where}` : "Remote";
  return where;
}
