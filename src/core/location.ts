import type { Workplace } from "./types.js";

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
  ["us", "United States"],
  ["usa", "United States"],
  ["u.s.", "United States"],
  ["united states", "United States"],
  ["united states of america", "United States"],
  ["uk", "United Kingdom"],
  ["gb", "United Kingdom"],
  ["united kingdom", "United Kingdom"],
  ["ca", "Canada"],
  ["can", "Canada"],
  ["canada", "Canada"],
  ["in", "India"],
  ["ind", "India"],
  ["india", "India"],
  ["br", "Brazil"],
  ["bra", "Brazil"],
  ["brazil", "Brazil"],
  ["brasil", "Brazil"],
  ["de", "Germany"],
  ["deu", "Germany"],
  ["germany", "Germany"],
  ["deutschland", "Germany"],
  ["fr", "France"],
  ["france", "France"],
  ["es", "Spain"],
  ["spain", "Spain"],
  ["pl", "Poland"],
  ["poland", "Poland"],
  ["ua", "Ukraine"],
  ["ukraine", "Ukraine"],
  ["ro", "Romania"],
  ["romania", "Romania"],
  ["bg", "Bulgaria"],
  ["bulgaria", "Bulgaria"],
  ["pt", "Portugal"],
  ["portugal", "Portugal"],
  ["nl", "Netherlands"],
  ["netherlands", "Netherlands"],
  ["se", "Sweden"],
  ["sweden", "Sweden"],
  ["ie", "Ireland"],
  ["ireland", "Ireland"],
  ["au", "Australia"],
  ["australia", "Australia"],
  ["nz", "New Zealand"],
  ["new zealand", "New Zealand"],
  ["mx", "Mexico"],
  ["mexico", "Mexico"],
  ["ar", "Argentina"],
  ["argentina", "Argentina"],
  ["co", "Colombia"],
  ["colombia", "Colombia"],
  ["cl", "Chile"],
  ["chile", "Chile"],
  ["pe", "Peru"],
  ["peru", "Peru"],
  ["sv", "El Salvador"],
  ["el salvador", "El Salvador"],
  ["cr", "Costa Rica"],
  ["costa rica", "Costa Rica"],
  ["ph", "Philippines"],
  ["philippines", "Philippines"],
  ["sg", "Singapore"],
  ["singapore", "Singapore"],
  ["jp", "Japan"],
  ["japan", "Japan"],
  ["kr", "South Korea"],
  ["south korea", "South Korea"],
  ["cn", "China"],
  ["china", "China"],
  ["il", "Israel"],
  ["israel", "Israel"],
  ["za", "South Africa"],
  ["south africa", "South Africa"],
  ["eg", "Egypt"],
  ["egypt", "Egypt"],
  ["ng", "Nigeria"],
  ["nigeria", "Nigeria"],
  ["ke", "Kenya"],
  ["kenya", "Kenya"],
  ["ae", "United Arab Emirates"],
  ["uae", "United Arab Emirates"],
  ["qa", "Qatar"],
  ["qatar", "Qatar"],
  ["th", "Thailand"],
  ["thailand", "Thailand"],
  ["vn", "Vietnam"],
  ["vietnam", "Vietnam"],
  ["id", "Indonesia"],
  ["indonesia", "Indonesia"],
  ["my", "Malaysia"],
  ["malaysia", "Malaysia"],
  ["tr", "Turkey"],
  ["turkey", "Turkey"],
  ["it", "Italy"],
  ["italy", "Italy"],
  ["ch", "Switzerland"],
  ["switzerland", "Switzerland"],
  ["at", "Austria"],
  ["austria", "Austria"],
  ["be", "Belgium"],
  ["belgium", "Belgium"],
  ["dk", "Denmark"],
  ["denmark", "Denmark"],
  ["no", "Norway"],
  ["norway", "Norway"],
  ["fi", "Finland"],
  ["finland", "Finland"],
  ["cz", "Czechia"],
  ["czechia", "Czechia"],
  ["czech republic", "Czechia"],
  ["gr", "Greece"],
  ["greece", "Greece"],
  ["hu", "Hungary"],
  ["hungary", "Hungary"],
  ["gi", "Gibraltar"],
  ["gibraltar", "Gibraltar"],
  ["pk", "Pakistan"],
  ["per", "Pakistan"],
  ["pakistan", "Pakistan"],
  ["rs", "Serbia"],
  ["serbia", "Serbia"],
  // Seen on live boards but previously unmapped, so their postings showed no
  // flag and, where the country was the last segment, lost it from the display.
  ["sa", "Saudi Arabia"],
  ["saudi arabia", "Saudi Arabia"],
  ["ksa", "Saudi Arabia"],
  ["mt", "Malta"],
  ["malta", "Malta"],
  ["hr", "Croatia"],
  ["croatia", "Croatia"],
  ["ma", "Morocco"],
  ["morocco", "Morocco"],
  ["tunisia", "Tunisia"],
  ["lt", "Lithuania"],
  ["lithuania", "Lithuania"],
  ["lv", "Latvia"],
  ["latvia", "Latvia"],
  ["ee", "Estonia"],
  ["estonia", "Estonia"],
  ["me", "Montenegro"],
  ["montenegro", "Montenegro"],
  ["cy", "Cyprus"],
  ["cyprus", "Cyprus"],
  ["am", "Armenia"],
  ["armenia", "Armenia"],
  ["ge", "Georgia"],
  ["georgia", "Georgia"],
  ["sk", "Slovakia"],
  ["slovakia", "Slovakia"],
  ["si", "Slovenia"],
  ["slovenia", "Slovenia"],
  ["do", "Dominican Republic"],
  ["dominican republic", "Dominican Republic"],
  ["uy", "Uruguay"],
  ["uruguay", "Uruguay"],
  ["ec", "Ecuador"],
  ["ecuador", "Ecuador"],
  ["gt", "Guatemala"],
  ["guatemala", "Guatemala"],
  ["bd", "Bangladesh"],
  ["bangladesh", "Bangladesh"],
  ["lk", "Sri Lanka"],
  ["sri lanka", "Sri Lanka"],
  ["tw", "Taiwan"],
  ["taiwan", "Taiwan"],
  // Boards spell this with a space as often as without.
  ["viet nam", "Vietnam"],
  ["np", "Nepal"],
  ["nepal", "Nepal"],
  ["hk", "Hong Kong"],
  ["hong kong", "Hong Kong"],
  ["united arab emirates", "United Arab Emirates"],
  ["russia", "Russia"],
  ["russian federation", "Russia"],
  ["luxembourg", "Luxembourg"],
  ["iceland", "Iceland"],
  ["belarus", "Belarus"],
  ["moldova", "Moldova"],
  ["albania", "Albania"],
  ["north macedonia", "North Macedonia"],
  ["macedonia", "North Macedonia"],
  ["bosnia and herzegovina", "Bosnia and Herzegovina"],
  ["bosnia", "Bosnia and Herzegovina"],
  ["kosovo", "Kosovo"],
  ["liechtenstein", "Liechtenstein"],
  ["monaco", "Monaco"],
  ["andorra", "Andorra"],
  ["türkiye", "Turkey"],
  ["turkiye", "Turkey"],
  ["korea", "South Korea"],
  ["republic of korea", "South Korea"],
  ["azerbaijan", "Azerbaijan"],
  ["kazakhstan", "Kazakhstan"],
  ["uzbekistan", "Uzbekistan"],
  ["kyrgyzstan", "Kyrgyzstan"],
  ["mongolia", "Mongolia"],
  ["cambodia", "Cambodia"],
  ["myanmar", "Myanmar"],
  ["brunei", "Brunei"],
  ["macau", "Macau"],
  ["macao", "Macau"],
  ["jordan", "Jordan"],
  ["lebanon", "Lebanon"],
  ["kuwait", "Kuwait"],
  ["bahrain", "Bahrain"],
  ["oman", "Oman"],
  ["iraq", "Iraq"],
  ["algeria", "Algeria"],
  ["ghana", "Ghana"],
  ["ethiopia", "Ethiopia"],
  ["uganda", "Uganda"],
  ["tanzania", "Tanzania"],
  ["rwanda", "Rwanda"],
  ["senegal", "Senegal"],
  ["cameroon", "Cameroon"],
  ["côte d'ivoire", "Côte d'Ivoire"],
  ["ivory coast", "Côte d'Ivoire"],
  ["zambia", "Zambia"],
  ["zimbabwe", "Zimbabwe"],
  ["botswana", "Botswana"],
  ["namibia", "Namibia"],
  ["mozambique", "Mozambique"],
  ["mauritius", "Mauritius"],
  ["nicaragua", "Nicaragua"],
  ["honduras", "Honduras"],
  ["panama", "Panama"],
  ["belize", "Belize"],
  ["jamaica", "Jamaica"],
  ["trinidad and tobago", "Trinidad and Tobago"],
  ["barbados", "Barbados"],
  ["bahamas", "Bahamas"],
  ["bolivia", "Bolivia"],
  ["paraguay", "Paraguay"],
  ["venezuela", "Venezuela"],
]);

/** US states, so "Virginia" and "VA" sort together. */
const US_STATES = new Map<string, string>([
  ["al", "AL"],
  ["alabama", "AL"],
  ["ak", "AK"],
  ["alaska", "AK"],
  ["az", "AZ"],
  ["arizona", "AZ"],
  ["ar", "AR"],
  ["arkansas", "AR"],
  ["ca", "CA"],
  ["california", "CA"],
  ["co", "CO"],
  ["colorado", "CO"],
  ["ct", "CT"],
  ["connecticut", "CT"],
  ["de", "DE"],
  ["delaware", "DE"],
  ["fl", "FL"],
  ["florida", "FL"],
  ["ga", "GA"],
  ["georgia", "GA"],
  ["hi", "HI"],
  ["hawaii", "HI"],
  ["id", "ID"],
  ["idaho", "ID"],
  ["il", "IL"],
  ["illinois", "IL"],
  ["in", "IN"],
  ["indiana", "IN"],
  ["ia", "IA"],
  ["iowa", "IA"],
  ["ks", "KS"],
  ["kansas", "KS"],
  ["ky", "KY"],
  ["kentucky", "KY"],
  ["la", "LA"],
  ["louisiana", "LA"],
  ["me", "ME"],
  ["maine", "ME"],
  ["md", "MD"],
  ["maryland", "MD"],
  ["ma", "MA"],
  ["massachusetts", "MA"],
  ["mi", "MI"],
  ["michigan", "MI"],
  ["mn", "MN"],
  ["minnesota", "MN"],
  ["ms", "MS"],
  ["mississippi", "MS"],
  ["mo", "MO"],
  ["missouri", "MO"],
  ["mt", "MT"],
  ["montana", "MT"],
  ["ne", "NE"],
  ["nebraska", "NE"],
  ["nv", "NV"],
  ["nevada", "NV"],
  ["nh", "NH"],
  ["new hampshire", "NH"],
  ["nj", "NJ"],
  ["new jersey", "NJ"],
  ["nm", "NM"],
  ["new mexico", "NM"],
  ["ny", "NY"],
  ["new york", "NY"],
  ["nc", "NC"],
  ["north carolina", "NC"],
  ["nd", "ND"],
  ["north dakota", "ND"],
  ["oh", "OH"],
  ["ohio", "OH"],
  ["ok", "OK"],
  ["oklahoma", "OK"],
  ["or", "OR"],
  ["oregon", "OR"],
  ["pa", "PA"],
  ["pennsylvania", "PA"],
  ["ri", "RI"],
  ["rhode island", "RI"],
  ["sc", "SC"],
  ["south carolina", "SC"],
  ["sd", "SD"],
  ["south dakota", "SD"],
  ["tn", "TN"],
  ["tennessee", "TN"],
  ["tx", "TX"],
  ["texas", "TX"],
  ["ut", "UT"],
  ["utah", "UT"],
  ["vt", "VT"],
  ["vermont", "VT"],
  ["va", "VA"],
  ["virginia", "VA"],
  ["wa", "WA"],
  ["washington", "WA"],
  ["wv", "WV"],
  ["west virginia", "WV"],
  ["wi", "WI"],
  ["wisconsin", "WI"],
  ["wy", "WY"],
  ["wyoming", "WY"],
  ["dc", "DC"],
  ["district of columbia", "DC"],
]);

/**
 * The ISO code for each canonical country name, which is all a flag needs.
 *
 * A flag emoji is the country's two letters written as regional indicators, so
 * nothing has to be hard-coded per country and any country added above gets its
 * flag by adding one line here.
 */
const COUNTRY_CODES = new Map<string, string>([
  ["United States", "US"],
  ["United Kingdom", "GB"],
  ["Canada", "CA"],
  ["India", "IN"],
  ["Brazil", "BR"],
  ["Germany", "DE"],
  ["France", "FR"],
  ["Spain", "ES"],
  ["Poland", "PL"],
  ["Ukraine", "UA"],
  ["Romania", "RO"],
  ["Bulgaria", "BG"],
  ["Portugal", "PT"],
  ["Netherlands", "NL"],
  ["Sweden", "SE"],
  ["Ireland", "IE"],
  ["Australia", "AU"],
  ["New Zealand", "NZ"],
  ["Mexico", "MX"],
  ["Argentina", "AR"],
  ["Colombia", "CO"],
  ["Chile", "CL"],
  ["Peru", "PE"],
  ["El Salvador", "SV"],
  ["Costa Rica", "CR"],
  ["Philippines", "PH"],
  ["Singapore", "SG"],
  ["Japan", "JP"],
  ["South Korea", "KR"],
  ["China", "CN"],
  ["Israel", "IL"],
  ["South Africa", "ZA"],
  ["Egypt", "EG"],
  ["Tunisia", "TN"],
  ["Nigeria", "NG"],
  ["Kenya", "KE"],
  ["United Arab Emirates", "AE"],
  ["Qatar", "QA"],
  ["Thailand", "TH"],
  ["Vietnam", "VN"],
  ["Indonesia", "ID"],
  ["Malaysia", "MY"],
  ["Turkey", "TR"],
  ["Italy", "IT"],
  ["Switzerland", "CH"],
  ["Austria", "AT"],
  ["Belgium", "BE"],
  ["Denmark", "DK"],
  ["Norway", "NO"],
  ["Finland", "FI"],
  ["Czechia", "CZ"],
  ["Greece", "GR"],
  ["Hungary", "HU"],
  ["Gibraltar", "GI"],
  ["Pakistan", "PK"],
  ["Serbia", "RS"],
  ["Saudi Arabia", "SA"],
  ["Malta", "MT"],
  ["Croatia", "HR"],
  ["Morocco", "MA"],
  ["Lithuania", "LT"],
  ["Latvia", "LV"],
  ["Estonia", "EE"],
  ["Montenegro", "ME"],
  ["Cyprus", "CY"],
  ["Armenia", "AM"],
  ["Slovakia", "SK"],
  ["Slovenia", "SI"],
  ["Dominican Republic", "DO"],
  ["Uruguay", "UY"],
  ["Ecuador", "EC"],
  ["Guatemala", "GT"],
  ["Bangladesh", "BD"],
  ["Sri Lanka", "LK"],
  ["Taiwan", "TW"],
  ["Hong Kong", "HK"],
  ["Georgia", "GE"],
  ["Nepal", "NP"],
  ["Russia", "RU"],
  ["Luxembourg", "LU"],
  ["Iceland", "IS"],
  ["Belarus", "BY"],
  ["Moldova", "MD"],
  ["Albania", "AL"],
  ["North Macedonia", "MK"],
  ["Bosnia and Herzegovina", "BA"],
  ["Liechtenstein", "LI"],
  ["Monaco", "MC"],
  ["Andorra", "AD"],
  ["Azerbaijan", "AZ"],
  ["Kazakhstan", "KZ"],
  ["Uzbekistan", "UZ"],
  ["Kyrgyzstan", "KG"],
  ["Mongolia", "MN"],
  ["Cambodia", "KH"],
  ["Myanmar", "MM"],
  ["Brunei", "BN"],
  ["Macau", "MO"],
  ["Jordan", "JO"],
  ["Lebanon", "LB"],
  ["Kuwait", "KW"],
  ["Bahrain", "BH"],
  ["Oman", "OM"],
  ["Iraq", "IQ"],
  ["Algeria", "DZ"],
  ["Ghana", "GH"],
  ["Ethiopia", "ET"],
  ["Uganda", "UG"],
  ["Tanzania", "TZ"],
  ["Rwanda", "RW"],
  ["Senegal", "SN"],
  ["Cameroon", "CM"],
  ["Côte d'Ivoire", "CI"],
  ["Zambia", "ZM"],
  ["Zimbabwe", "ZW"],
  ["Botswana", "BW"],
  ["Namibia", "NA"],
  ["Mozambique", "MZ"],
  ["Mauritius", "MU"],
  ["Nicaragua", "NI"],
  ["Honduras", "HN"],
  ["Panama", "PA"],
  ["Belize", "BZ"],
  ["Jamaica", "JM"],
  ["Trinidad and Tobago", "TT"],
  ["Barbados", "BB"],
  ["Bahamas", "BS"],
  ["Bolivia", "BO"],
  ["Paraguay", "PY"],
  ["Venezuela", "VE"],
]);

/**
 * The flag for a country name, or "" when it is not one we know.
 *
 * Built from the code rather than stored: a flag emoji is the two letters as
 * regional indicator symbols (U+1F1E6 is A), so this cannot drift out of step
 * with the country list the way a second table would.
 */
/** The country an ISO alpha-2 code names, for platforms that publish one. */
export function countryFromAlpha2(code: string | null | undefined): string | null {
  const wanted = String(code ?? "")
    .trim()
    .toUpperCase();
  if (wanted.length !== 2) return null;
  for (const [name, iso] of COUNTRY_CODES) if (iso === wanted) return name;
  return null;
}

/** One spelling for a country however it is written ("US", "usa", "United States"), or the text as given when it is not a known country. */
export function countryName(text: string | null | undefined): string {
  const key = String(text ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
  return COUNTRIES.get(key) ?? key;
}

export function flagFor(country: string | null | undefined): string {
  const code = country ? COUNTRY_CODES.get(country) : undefined;
  if (!code) return "";
  return String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

/** Cities boards spell more than one way. Kept short and evidenced. */
const CITY_ALIASES = new Map<string, string>([
  ["bangalore", "Bengaluru"],
  ["bombay", "Mumbai"],
  ["calcutta", "Kolkata"],
  ["madras", "Chennai"],
  ["kyiv", "Kyiv"],
  ["kiev", "Kyiv"],
  ["gdansk", "Gdańsk"],
  ["krakow", "Kraków"],
  ["sao paulo", "São Paulo"],
]);

/**
 * Cities whose country is unambiguous, for the boards that name only the city.
 *
 * 129 of 332 postings in one sweep gave a city and no country, so without this
 * most rows carry no flag at all. Deliberately short and only unambiguous
 * entries: there is a Birmingham and a Cambridge on two continents each, and
 * guessing between them would put a wrong flag on a real job, which is worse
 * than none.
 */
const CITY_COUNTRIES = new Map<string, string>([
  // US cities named without a state or country, which boards do constantly.
  ["san francisco", "United States"],
  ["new york", "United States"],
  ["nyc", "United States"],
  ["chicago", "United States"],
  ["dallas", "United States"],
  ["austin", "United States"],
  ["seattle", "United States"],
  ["boston", "United States"],
  ["denver", "United States"],
  ["atlanta", "United States"],
  ["houston", "United States"],
  ["miami", "United States"],
  ["philadelphia", "United States"],
  ["phoenix", "United States"],
  ["san diego", "United States"],
  ["los angeles", "United States"],
  ["san jose", "United States"],
  ["palo alto", "United States"],
  ["mountain view", "United States"],
  ["sunnyvale", "United States"],
  ["santa clara", "United States"],
  ["salt lake city", "United States"],
  ["minneapolis", "United States"],
  ["detroit", "United States"],
  ["pittsburgh", "United States"],
  ["nashville", "United States"],
  ["charlotte", "United States"],
  ["raleigh", "United States"],
  ["orlando", "United States"],
  ["tampa", "United States"],
  ["portland", "United States"],
  ["sacramento", "United States"],
  ["las vegas", "United States"],
  ["kansas city", "United States"],
  ["st. louis", "United States"],
  ["indianapolis", "United States"],
  ["columbus", "United States"],
  ["cleveland", "United States"],
  ["cincinnati", "United States"],
  ["milwaukee", "United States"],
  ["baltimore", "United States"],
  ["arlington", "United States"],
  ["brooklyn", "United States"],
  ["oakland", "United States"],
  ["irvine", "United States"],
  ["bellevue", "United States"],
  ["boulder", "United States"],
  ["ann arbor", "United States"],
  ["bengaluru", "India"],
  ["pune", "India"],
  ["hyderabad", "India"],
  ["chennai", "India"],
  ["mumbai", "India"],
  ["kolkata", "India"],
  ["gurugram", "India"],
  ["noida", "India"],
  ["ahmedabad", "India"],
  ["kochi", "India"],
  ["jaipur", "India"],
  ["kyiv", "Ukraine"],
  ["lviv", "Ukraine"],
  ["kharkiv", "Ukraine"],
  ["odesa", "Ukraine"],
  ["vinnytsia", "Ukraine"],
  ["zhytomyr", "Ukraine"],
  ["chernivtsi", "Ukraine"],
  ["ivano-frankivsk", "Ukraine"],
  ["dnipro", "Ukraine"],
  ["tbilisi", "Georgia"],
  ["batumi", "Georgia"],
  ["kutaisi", "Georgia"],
  ["rustavi", "Georgia"],
  ["gori", "Georgia"],
  ["zugdidi", "Georgia"],
  ["poti", "Georgia"],
  ["são paulo", "Brazil"],
  ["sao paulo", "Brazil"],
  ["rio de janeiro", "Brazil"],
  ["belo horizonte", "Brazil"],
  ["curitiba", "Brazil"],
  ["porto alegre", "Brazil"],
  ["sofia", "Bulgaria"],
  ["plovdiv", "Bulgaria"],
  ["bucharest", "Romania"],
  ["cluj-napoca", "Romania"],
  ["timisoara", "Romania"],
  ["iasi", "Romania"],
  ["warsaw", "Poland"],
  ["kraków", "Poland"],
  ["krakow", "Poland"],
  ["wrocław", "Poland"],
  ["wroclaw", "Poland"],
  ["gdańsk", "Poland"],
  ["gdansk", "Poland"],
  ["poznań", "Poland"],
  ["poznan", "Poland"],
  ["belgrade", "Serbia"],
  ["novi sad", "Serbia"],
  ["budapest", "Hungary"],
  ["prague", "Czechia"],
  ["brno", "Czechia"],
  ["stockholm", "Sweden"],
  ["gothenburg", "Sweden"],
  ["malmö", "Sweden"],
  ["copenhagen", "Denmark"],
  ["oslo", "Norway"],
  ["helsinki", "Finland"],
  ["amsterdam", "Netherlands"],
  ["rotterdam", "Netherlands"],
  ["utrecht", "Netherlands"],
  ["madrid", "Spain"],
  ["barcelona", "Spain"],
  ["valencia", "Spain"],
  ["málaga", "Spain"],
  ["lisbon", "Portugal"],
  ["porto", "Portugal"],
  ["berlin", "Germany"],
  ["munich", "Germany"],
  ["hamburg", "Germany"],
  ["cologne", "Germany"],
  ["frankfurt", "Germany"],
  ["stuttgart", "Germany"],
  ["paris", "France"],
  ["lyon", "France"],
  ["toulouse", "France"],
  ["marseille", "France"],
  ["milan", "Italy"],
  ["rome", "Italy"],
  ["turin", "Italy"],
  ["vienna", "Austria"],
  ["zurich", "Switzerland"],
  ["geneva", "Switzerland"],
  ["brussels", "Belgium"],
  ["athens", "Greece"],
  ["london", "United Kingdom"],
  ["manchester", "United Kingdom"],
  ["edinburgh", "United Kingdom"],
  ["glasgow", "United Kingdom"],
  ["leeds", "United Kingdom"],
  ["bristol", "United Kingdom"],
  ["dublin", "Ireland"],
  ["cork", "Ireland"],
  ["toronto", "Canada"],
  ["vancouver", "Canada"],
  ["montreal", "Canada"],
  ["ottawa", "Canada"],
  ["mexico city", "Mexico"],
  ["guadalajara", "Mexico"],
  ["monterrey", "Mexico"],
  ["bogotá", "Colombia"],
  ["bogota", "Colombia"],
  ["medellín", "Colombia"],
  ["medellin", "Colombia"],
  ["buenos aires", "Argentina"],
  ["santiago", "Chile"],
  ["lima", "Peru"],
  ["san salvador", "El Salvador"],
  ["san josé", "Costa Rica"],
  ["manila", "Philippines"],
  ["cebu", "Philippines"],
  ["taguig", "Philippines"],
  ["singapore", "Singapore"],
  ["bangkok", "Thailand"],
  ["jakarta", "Indonesia"],
  ["kuala lumpur", "Malaysia"],
  ["hanoi", "Vietnam"],
  ["tokyo", "Japan"],
  ["osaka", "Japan"],
  ["seoul", "South Korea"],
  ["shanghai", "China"],
  ["beijing", "China"],
  ["shenzhen", "China"],
  ["tel aviv", "Israel"],
  ["cairo", "Egypt"],
  ["lagos", "Nigeria"],
  ["nairobi", "Kenya"],
  ["cape town", "South Africa"],
  ["johannesburg", "South Africa"],
  ["dubai", "United Arab Emirates"],
  ["abu dhabi", "United Arab Emirates"],
  ["istanbul", "Turkey"],
  ["lahore", "Pakistan"],
  ["karachi", "Pakistan"],
  ["islamabad", "Pakistan"],
  ["sydney", "Australia"],
  ["melbourne", "Australia"],
  ["brisbane", "Australia"],
  ["auckland", "New Zealand"],
  ["riyadh", "Saudi Arabia"],
  ["jeddah", "Saudi Arabia"],
  ["doha", "Qatar"],
  ["kuwait city", "Kuwait"],
  ["manama", "Bahrain"],
  ["muscat", "Oman"],
  ["amman", "Jordan"],
  ["beirut", "Lebanon"],
  ["yerevan", "Armenia"],
  ["baku", "Azerbaijan"],
  ["almaty", "Kazakhstan"],
  ["tashkent", "Uzbekistan"],
  ["minsk", "Belarus"],
  ["reykjavik", "Iceland"],
  ["tirana", "Albania"],
  ["skopje", "North Macedonia"],
  ["sarajevo", "Bosnia and Herzegovina"],
  ["chisinau", "Moldova"],
  ["pristina", "Kosovo"],
  ["accra", "Ghana"],
  ["addis ababa", "Ethiopia"],
  ["kampala", "Uganda"],
  ["dar es salaam", "Tanzania"],
  ["kigali", "Rwanda"],
  ["dakar", "Senegal"],
  ["tegucigalpa", "Honduras"],
  ["san pedro sula", "Honduras"],
  ["managua", "Nicaragua"],
  ["montevideo", "Uruguay"],
  ["asunción", "Paraguay"],
  ["asuncion", "Paraguay"],
  ["caracas", "Venezuela"],
  ["dhaka", "Bangladesh"],
  ["ho chi minh city", "Vietnam"],
  ["taipei", "Taiwan"],
  ["phnom penh", "Cambodia"],
  ["ulaanbaatar", "Mongolia"],
]);

const REMOTE_WORDS = /\b(remote|work from home|wfh|telecommute|distributed|anywhere|virtual)\b/i;

/**
 * The same words, every occurrence.
 *
 * Its own regex rather than a `g` flag on the one above: `test` on a global
 * regex carries `lastIndex` between calls and starts returning false on strings
 * it already matched, which is a bug waiting on whoever reuses it next.
 *
 * Needed because boards write remoteness more than once — SmartRecruiters gave
 * BlueAlly's posting the city "Remote, REMOTE, us". Stripping only the first
 * left "REMOTE" behind as the city, and the card read
 * "Remote · REMOTE, United States", saying it twice.
 */
const REMOTE_WORDS_ALL = new RegExp(REMOTE_WORDS.source, "gi");

/**
 * How a job is worked, from a platform's own field or from the location text.
 *
 * Most ATSs publish this as a three-way value — Workday's `remoteType`,
 * Ashby's `workplaceType`, Workable's `workplace`, Pinpoint's
 * `workplace_type` — and every reader here collapsed it to a boolean, so
 * "Hybrid" became indistinguishable from five days in the office. Worse, the
 * readers disagreed about which way it collapsed: two of them counted hybrid
 * as remote and the rest did not.
 *
 * `stated` is the platform's value and is believed outright. `text` is the
 * location and title, read only when the platform said nothing, and only for
 * an explicit word — silence means unknown, not onsite, because most boards
 * simply do not publish the field.
 */
/** Remote some of the time, as Workday's "Partially Remote" says: hybrid, though it contains the word "remote". */
const PARTLY_REMOTE = /\b(?:partial(?:ly)?|partly|sometimes|occasional(?:ly)?)\s*[- ]?\s*remote\b/i;
/** Workday's "Not Remote", and "non-remote": onsite, though it contains the word "remote". */
const NOT_REMOTE = /\b(?:not|non|no)\s*[- ]?\s*remote\b/i;

export function classifyWorkplace(
  stated: string | null | undefined,
  text: string | null | undefined = "",
): "remote" | "hybrid" | "onsite" | null {
  const said = String(stated ?? "").trim();
  if (said) {
    // Checked before remote: "Hybrid Remote" is hybrid, and several boards
    // write it exactly that way.
    if (/hybrid|flex(ible)?\s*(work|place)?/i.test(said)) return "hybrid";
    // Workday writes "Partially Remote" for hybrid and "Not Remote" for onsite; both contain the word "remote".
    if (PARTLY_REMOTE.test(said)) return "hybrid";
    if (NOT_REMOTE.test(said)) return "onsite";
    if (/remote|telecommut|work\s*from\s*home|wfh|anywhere/i.test(said)) return "remote";
    if (/on-?\s?site|in-?\s?office|in-?\s?person|onpremise|on_site/i.test(said)) return "onsite";
  }
  const words = String(text ?? "");
  if (/\bhybrid\b/i.test(words) || PARTLY_REMOTE.test(words)) return "hybrid";
  if (NOT_REMOTE.test(words)) return "onsite";
  // Optional attendance and onboarding describe visits, not the ongoing
  // arrangement. Ignore those mentions so remote wording or a boolean fallback
  // survives; an unrelated onsite mention still establishes onsite work.
  const onsite = /\bon[ -_]?site\b|\bin[ -]?office\b|\bin[ -]?person\b/gi;
  for (const match of words.matchAll(onsite)) {
    const before = words.slice(0, match.index);
    const after = words.slice(match.index! + match[0].length);
    const optional =
      /\boptional(?:\s+(?:office|attendance|visits?|days?|at|the|to)){0,3}\s*$/i.test(before) ||
      /^\s*(?:(?:attendance|visits?|days?|is|are)\s+){0,2}optional\b/i.test(after);
    const onboarding =
      /^\s*(?:(?:for|initial|required|mandatory)\s+){0,2}(?:onboarding|orientation)\b/i.test(after) ||
      /\b(?:onboarding|orientation)(?:\s+(?:is|will|be|held)){0,3}\s*$/i.test(before);
    if (!optional && !onboarding) return "onsite";
  }
  if (REMOTE_WORDS.test(words)) return "remote";
  return null;
}

// A known workplace classification takes precedence over a broader remote flag or text hint.
export function remoteForWorkplace(workplace: Workplace | null | undefined, fallback: boolean): boolean {
  return workplace ? workplace === "remote" : fallback;
}

/** Values that name no place at all. */
const NON_PLACES = /^(worldwide|global|multiple locations?|\d+\s+locations?|various|flexible|n\/?a|tbd|-)$/i;
/** Several offices in one string — semicolons, "or" or a spaced pipe between alternatives. */
// Read on text whose spaces are squeezed (see squeezed); a pattern that starts with \s* or \s+ is slow on a long run of spaces.
const MULTI_LOC_SPLIT = / ?; ?| or | \| /i;

/** A location with every run of whitespace made one space and cut to a sane length, so no pattern here can be slowed by a crafted string; a place in parentheses is read as one more part ("Remote (Canada)" as "Remote, Canada"). */
function squeezed(raw: string): string {
  return (
    raw
      .slice(0, 1000)
      .replace(/\s+/g, " ")
      // How the job is worked is not a place ("Austin, TX (Hybrid)"); remote words stay, since a part saying only that reads as remote.
      .replace(/ ?\((?:hybrid|on-?site|in[- ]office|office|in[- ]person)\)/gi, "")
      // Alternatives inside parentheses are separate places: "Remote (United States | Canada)".
      .replace(/ ?\(([^()]*)\)/g, (_m, inner: string) => `, ${inner.replace(/ ?\| ?/g, "; ")}`)
  );
}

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
  /** The country's flag, or "" when the country is unknown or unrecognised. */
  flag: string;
}

const title = (s: string) =>
  s
    .split(/\s+/)
    .map((w) => (w.length > 2 || /^[a-z]/.test(w) ? w[0]!.toUpperCase() + w.slice(1) : w))
    .join(" ");

/** One office named in a string — no semicolon / "or" lists. */
function placeOnly(parsed: ParsedLocation): string {
  if (parsed.city || parsed.region) {
    return [parsed.city, parsed.country === "United States" ? parsed.region : null].filter(Boolean).join(", ");
  }
  // A part that is only the country adds nothing before it, so "Poland | Remote" shows "Poland", not "Poland, Poland".
  if (parsed.country && parsed.display === parsed.country) return "";
  return parsed.display;
}

/** A segment that names only remoteness, with no city or region to show. */
function isRemoteOnly(parsed: ParsedLocation): boolean {
  return parsed.remote && !parsed.city && !parsed.region && parsed.display === "Remote";
}

function combineMultiLocation(segments: ParsedLocation[], raw: string): ParsedLocation {
  const remote = segments.some((s) => s.remote) || REMOTE_WORDS.test(raw);
  const physical = segments.filter((s) => !isRemoteOnly(s));
  if (!physical.length) {
    return { raw, city: null, region: null, country: null, remote: true, display: "Remote", flag: "" };
  }

  const countries = physical.map((s) => s.country);
  const country = countries.every((c) => c && c === countries[0]) ? countries[0]! : null;
  const places = physical.map(placeOnly).filter(Boolean);
  const display =
    country && places.length === physical.length
      ? `${places.join(" · ")}, ${country}`
      : physical
          .map((s) => s.display)
          .filter(Boolean)
          .join(" · ") || raw;
  const first = physical[0];
  return {
    raw,
    city: first?.city ?? null,
    region: first?.region ?? null,
    country,
    remote,
    display,
    flag: flagFor(country),
  };
}

function parseLocationSegment(original: string): ParsedLocation {
  const empty: ParsedLocation = {
    raw: original,
    city: null,
    region: null,
    country: null,
    remote: false,
    display: original,
    flag: "",
  };
  if (!original) return { ...empty, display: "" };

  // Remoteness first, so it does not end up parsed as a city.
  const remote = REMOTE_WORDS.test(original);
  // "Kyiv Office", "Branch HQ" and "Sofia Office" name a place with a suffix about the company, not the geography; spaces are squeezed first so no pattern can be slowed by a long run of them.
  let rest = squeezed(original)
    .replace(/ (office|hq|headquarters|campus|site)\b\.?$/i, "")
    .replace(/\bremote ?[-–—:] ?/gi, "")
    .replace(/[-–—/|] ?remote\b/gi, "")
    .replace(REMOTE_WORDS_ALL, "")
    .replace(/ {2,}/g, " ")
    .trim()
    .replace(/ ?[,/|]$/, "")
    .replace(/^[,/|-] ?/, "")
    .trim();

  if (!rest || NON_PLACES.test(rest)) {
    return { ...empty, remote, display: remote ? "Remote" : original };
  }

  // "IN - Bangalore, India" leads with a country code; drop it rather than read
  // it as a city. Only when what follows still names somewhere.
  // A leading country, as a code or a name: "IN - Bangalore, India",
  // "India - Bengaluru", "PER - Lahore". Remembered rather than dropped, so a
  // posting that names its country only at the front still gets one.
  let prefixCountry: string | null = null;
  rest = rest.replace(/^([a-z .]{2,24}?)\s*[-–—]\s*(?=\S)/i, (m, head: string) => {
    const known = COUNTRIES.get(head.trim().toLowerCase());
    if (!known) return m;
    prefixCountry = known;
    return "";
  });

  // A trailing postal code is not a place: "Fort Worth, TX, USA, 76177" ended
  // on the ZIP, so the country segment was never the last one and went unread.
  rest = rest.replace(/\s*,\s*\d{4,5}(?:-\d{4})?\s*$/, "");

  // "Wichita, KS USA" separates the country with a space rather than a comma,
  // so the segment read as the region was "KS USA" and matched nothing.
  rest = rest.replace(/\s+([A-Za-z.]{2,14})\s*$/, (whole, tail: string) =>
    COUNTRIES.has(tail.trim().toLowerCase()) ? `, ${tail.trim()}` : whole,
  );

  const parts = rest
    .split(/\s*,\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  let country: string | null = null;
  let region: string | null = null;
  let city: string | null = null;
  let usStateTail = false;

  // A two-letter code can be both a state and a country — CA is California and
  // Canada, IN is Indiana and India, DE is Delaware and Germany. Shape decides:
  // "Palo Alto, CA" is two parts and American convention, while "Bengaluru, KA,
  // in" puts the country third. Reading CA as Canada turned a Palo Alto office
  // into a Canadian one.
  if (parts.length) {
    const raw = parts[parts.length - 1]!;
    const last = raw.toLowerCase();
    const namedCountry = COUNTRIES.get(last);
    const cityCountry =
      parts.length === 2
        ? CITY_COUNTRIES.get((CITY_ALIASES.get(parts[0]!.toLowerCase()) ?? parts[0]!).toLowerCase())
        : undefined;
    // Lower-case ISO codes on otherwise cased addresses are countries; upper-
    // case codes retain the American state convention. Full-name collisions
    // such as Georgia need an unambiguous city to settle them.
    const looksIsoCode = raw.length === 2 && raw === last && parts.slice(0, -1).some((part) => /[A-Z]/.test(part));
    // A known city settles a code too: "Pune, IN" is India, while "Indianapolis, IN" stays Indiana.
    const confirmedNamedCountry = Boolean(cityCountry) && cityCountry === namedCountry;
    // "Chicago, Chicago, IL" and "US, Boston, MA" end on a state: a US city, a repeated city-and-county or a leading US says so, while "Tel Aviv, Tel Aviv, IL" stays Israel.
    const cityOf = (part: string) => CITY_COUNTRIES.get((CITY_ALIASES.get(part.toLowerCase()) ?? part).toLowerCase());
    usStateTail =
      parts.length >= 3 &&
      raw.length === 2 &&
      raw === raw.toUpperCase() &&
      US_STATES.has(last) &&
      !parts.slice(0, -1).some((part) => cityOf(part) && cityOf(part) !== "United States") &&
      parts
        .slice(0, -1)
        .some(
          (part, i) =>
            cityOf(part) === "United States" ||
            COUNTRIES.get(part.toLowerCase()) === "United States" ||
            part.toLowerCase() === parts[i + 1]?.toLowerCase(),
        );
    const ambiguous =
      (parts.length === 2 && US_STATES.has(last) && !looksIsoCode && !confirmedNamedCountry) || usStateTail;
    if (namedCountry && !ambiguous) {
      country = namedCountry;
      parts.pop();
    }
  }
  // Workday writes its locations largest-first — "US, Texas, Angleton",
  // "United States, Ohio, Holland" — the reverse of the city-first order every
  // other board uses. Read from the tail, the country was never found, the last
  // segment became the region and was then dropped from the display: the
  // Angleton posting printed as "US, Texas" with no flag, having been handed
  // both the country and the city.
  //
  // A code that is also a state ("IN", "CA", "DE") is left alone: leading it is
  // rarer than the American convention it would break.
  let countryFirst = false;
  if (!country && parts.length > 1) {
    const head = parts[0]!.toLowerCase();
    const namedCountry = COUNTRIES.get(head);
    const cityCountry = CITY_COUNTRIES.get(parts[parts.length - 1]!.toLowerCase());
    // A full country name in the country-first position is explicit enough on
    // its own. Only short codes such as CA/IN/DE still need city evidence when
    // they collide with a state abbreviation.
    // "Mexico, NY" and "Lebanon, PA" are American towns: a state after a country's name is the American city-state order, except where the country's own region codes are the same letters (Western Australia's WA, Brazil's PA and SC).
    const tail = parts[parts.length - 1]!;
    const usTown =
      parts.length === 2 &&
      US_STATES.has(tail.toLowerCase()) &&
      (tail.length > 2 || (tail === tail.toUpperCase() && namedCountry !== "Australia" && namedCountry !== "Brazil"));
    if (namedCountry && !usTown && (head.length > 2 || !US_STATES.has(head) || cityCountry === namedCountry)) {
      country = namedCountry;
      parts.shift();
      countryFirst = true;
    }
  }
  if (countryFirst && country === "United States" && parts.length > 1 && US_STATES.has(parts.at(-1)!.toLowerCase())) {
    region = US_STATES.get(parts.pop()!.toLowerCase())!;
  } else if (countryFirst && parts.length > 1) {
    const head = parts.shift()!;
    region =
      country === "United States" && US_STATES.has(head.toLowerCase())
        ? US_STATES.get(head.toLowerCase())!
        : title(head);
  }
  if (!countryFirst && parts.length > 1) {
    const mid = parts[parts.length - 1]!.toLowerCase();
    if (country === "United States" && US_STATES.has(mid)) {
      region = US_STATES.get(mid)!;
      parts.pop();
    } else if (!country && US_STATES.has(mid) && (parts.length === 2 || usStateTail)) {
      // "Austin, TX" with no country: American convention, and the state is the tell.
      region = US_STATES.get(mid)!;
      country = "United States";
      parts.pop();
    } else {
      region = title(parts.pop()!);
    }
  }
  if (parts.length) {
    const name = parts.join(", ");
    city = CITY_ALIASES.get(name.toLowerCase()) ?? title(name);
  }
  if (!country) country = prefixCountry;
  // Last resort: a city whose country is not in doubt. Only ever fills a gap,
  // never overrides something the posting actually said.
  if (!country && city) country = CITY_COUNTRIES.get(city.toLowerCase()) ?? null;
  // "Guindy, Chennai" names a neighbourhood before its city, so the part read
  // as the region is the one the gazetteer knows.
  if (!country && region) country = CITY_COUNTRIES.get(region.toLowerCase()) ?? null;

  // City and country, plus the US state because American readers expect it.
  // Regions elsewhere are the main reason the same place reads three ways —
  // "Bengaluru, Karnataka, India", "Bengaluru, KA, in" and "Bangalore, India"
  // are one office — so they are parsed and kept but not printed.
  const display =
    [city, country === "United States" ? region : null, country].filter(Boolean).join(", ") ||
    (remote ? "Remote" : original);
  return { raw: original, city, region, country, remote, display, flag: flagFor(country) };
}

export function parseLocation(raw: string | null | undefined): ParsedLocation {
  const original = String(raw ?? "").trim();
  const empty: ParsedLocation = {
    raw: original,
    city: null,
    region: null,
    country: null,
    remote: false,
    display: original,
    flag: "",
  };
  if (!original) return { ...empty, display: "" };
  if (MULTI_LOC_SPLIT.test(squeezed(original))) {
    const segments = squeezed(original)
      .split(MULTI_LOC_SPLIT)
      .map((s) => s.trim())
      .filter(Boolean);
    if (segments.length > 1) {
      return combineMultiLocation(segments.map(parseLocationSegment), original);
    }
  }
  return parseLocationSegment(original);
}

/**
 * The one line a report should print for a posting.
 *
 * The flag leads, where the country is known: at a glance it separates a role
 * in your own country from one that is not, which is the first thing a reader
 * of a job list wants and the slowest thing to read out of prose. Where the
 * country is unknown there is no flag and no placeholder, because a wrong flag
 * is worse than none.
 */
export function locationLabel(raw: string | null | undefined, jobIsRemote = false, withFlag = true): string {
  const parsed = parseLocation(raw);
  const where = parsed.display;
  // The flag goes on the place, not on the word "Remote" — "Remote · 🇵🇭
  // Philippines" reads correctly, "🇵🇭 Remote · Philippines" attaches a country
  // to the arrangement rather than to the geography.
  const flag = withFlag && parsed.flag ? `${parsed.flag} ` : "";
  const place = where && where !== "Remote" ? `${flag}${where}` : "";
  if (parsed.remote || jobIsRemote) return place ? `Remote · ${place}` : "Remote";
  return place || where;
}

/** How a posting's stated place sits against the one a search asked for. */
export type LocationFit = "match" | "possible" | "elsewhere" | "abroad";

/** Canadian province and territory codes, which settle a trailing "CA" as Canada ("Calgary, AB, CA"). */
const CA_PROVINCES = new Set(["ab", "bc", "mb", "nb", "nl", "ns", "nt", "nu", "on", "pe", "qc", "sk", "yt"]);

/** Whether the text itself names the country it parsed to, or a lone city makes it certain, so a guess from "London, ON" never counts as abroad. */
function countryIsSure(parsed: ParsedLocation): boolean {
  if (!parsed.country) return false;
  if (parsed.country === "United States" || !parsed.region) return true;
  const parts = parsed.raw.split(/[,;|/·]|\s[-–—]\s/).map((part) => part.trim());
  const naming = parts.filter((part) => COUNTRIES.get(part.toLowerCase()) === parsed.country);
  // An upper-case code that is also a state ("Springfield, Sangamon, IL") is sure only when a known city backs the country up.
  const stateCodeOnly = naming.every(
    (part) => part.length === 2 && part === part.toUpperCase() && US_STATES.has(part.toLowerCase()),
  );
  if (naming.length && stateCodeOnly) {
    if (parsed.country === "Canada" && CA_PROVINCES.has(parsed.region.toLowerCase())) return true;
    return parts.some((part) => CITY_COUNTRIES.get(part.toLowerCase()) === parsed.country);
  }
  return naming.length > 0;
}

/** Judges postings against a requested place, or returns null when the request names no place to judge by. */
/** The places a search names, as an index can be asked for them; a string that names no place, such as "Remote", gives none. */
export function searchPlaces(wanted: string | null | undefined): Array<{ text: string; country: boolean }> {
  return squeezed(String(wanted ?? ""))
    .split(MULTI_LOC_SPLIT)
    .map((part) => part.trim())
    .filter((part) => part && !NON_PLACES.test(part) && !isRemoteOnly(parseLocationSegment(part)))
    .map((text) => ({ text, country: !US_STATES.has(text.toLowerCase()) && COUNTRIES.has(text.toLowerCase()) }));
}

export function locationJudge(
  wanted: string | null | undefined,
): ((raw: string, remote: boolean) => LocationFit) | null {
  const places = squeezed(String(wanted ?? ""))
    .split(MULTI_LOC_SPLIT)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const key = part.toLowerCase();
      // A bare "CA" or "Georgia" is read as the state, the American convention the parser follows too.
      const state = US_STATES.get(key) ?? null;
      const country = state ? "United States" : (COUNTRIES.get(key) ?? null);
      const parsed = parseLocationSegment(part);
      if (state || country) return { state, city: null, country, countryStated: true, wholeCountry: !state };
      // "Remote, US" names a country to judge by; "Remote" alone names none.
      if (!parsed.city && parsed.country) {
        return { state: null, city: null, country: parsed.country, countryStated: true, wholeCountry: true };
      }
      if (isRemoteOnly(parsed) || !parsed.city) return null;
      const countryStated = parsed.region !== null || part.includes(",");
      return { state: null, city: parsed.city, country: parsed.country, countryStated, wholeCountry: false };
    })
    .filter((place) => place !== null);
  if (!places.length) return null;

  const judgeOne = (place: (typeof places)[number], raw: string, remote: boolean): LocationFit => {
    const parsed = parseLocation(raw);
    const sure = countryIsSure(parsed);
    const abroad = sure && place.country !== null && parsed.country !== place.country;
    if (abroad && place.countryStated) return "abroad";
    if (place.wholeCountry) return parsed.country === place.country ? "match" : "possible";
    const segments = squeezed(raw)
      .split(MULTI_LOC_SPLIT)
      .map((part) => parseLocationSegment(part.trim()));
    if (place.state && segments.some((s) => s.region === place.state && s.country === "United States")) return "match";
    if (place.city) {
      const city = place.city.toLowerCase();
      const named = new RegExp(`(^|[^\\p{L}])${city.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}])`, "iu");
      if (named.test(raw) || segments.some((s) => s.city?.toLowerCase() === city)) return "match";
    }
    if (abroad) return "abroad";
    // Remote work, or a posting that names no city, may still be open to someone there.
    return remote || (!parsed.city && !parsed.region) ? "possible" : "elsewhere";
  };

  const order: LocationFit[] = ["match", "possible", "elsewhere", "abroad"];
  // Each place a posting lists is judged on its own, so "Remote Ireland; Remote, United Kingdom" is abroad and "United States or Canada" a match.
  return (raw, remote) => {
    const parts = squeezed(raw)
      .split(MULTI_LOC_SPLIT)
      .map((part) => part.trim())
      .filter(Boolean);
    // A part that says only "Remote" belongs to the places beside it, so "Poland | Remote" is Poland, worked remotely.
    const placed = parts.filter((part) => !isRemoteOnly(parseLocationSegment(part)));
    const listed = parts.length > 1 ? (placed.length ? placed : parts) : [raw];
    return places
      .flatMap((place) => listed.map((part) => judgeOne(place, part, remote)))
      .sort((a, b) => order.indexOf(a) - order.indexOf(b))[0]!;
  };
}
