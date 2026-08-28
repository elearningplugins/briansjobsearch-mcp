import test from "node:test";
import assert from "node:assert/strict";

import { parseLocation, locationLabel } from "../src/core/location.js";

/**
 * A sweep of 391 QA postings produced 253 distinct location strings. Every case
 * below is taken from it.
 */

test("one office spelled five ways reads as one place", () => {
  const forms = [
    "Bengaluru, Karnataka, India",
    "Bengaluru, KA, in",
    "Bangalore, India",
    "IN - Bangalore, India",
  ];
  const labels = new Set(forms.map((f) => locationLabel(f)));
  assert.deepEqual([...labels], ["Bengaluru, India"], "all four collapse");
});

test("a US state is normalised and kept, because readers expect it", () => {
  assert.equal(locationLabel("Alexandria, Virginia, United States"), "Alexandria, VA, United States");
  assert.equal(locationLabel("San Jose, CA, us"), "San Jose, CA, United States");
  // "Austin, TX" names no country, and the state is the tell.
  assert.equal(locationLabel("Austin, TX"), "Austin, TX, United States");
});

test("a region outside the US is parsed but not printed", () => {
  // Printing it is what made one place read three ways; the data keeps it.
  const parsed = parseLocation("Bengaluru, Karnataka, India");
  assert.equal(parsed.region, "Karnataka", "still parsed");
  assert.equal(parsed.display, "Bengaluru, India", "not printed");
});

test("remoteness is separated from geography", () => {
  assert.equal(locationLabel("US, Remote"), "Remote · United States");
  assert.equal(locationLabel("Remote - United States"), "Remote · United States");
  assert.equal(locationLabel("São Paulo / Remote"), "Remote · São Paulo");
  assert.equal(locationLabel("Remote"), "Remote");
  assert.equal(parseLocation("US, Remote").remote, true);
  assert.equal(parseLocation("Austin, TX").remote, false);
});

test("a posting flagged remote says so even when its location does not", () => {
  // The board's own flag and the location text disagree constantly.
  assert.equal(locationLabel("Palo Alto, CA", true), "Remote · Palo Alto, CA, United States");
});

test("an office suffix is about the company, not the place", () => {
  assert.equal(locationLabel("Kyiv Office"), "Kyiv");
  assert.equal(locationLabel("Sofia Office"), "Sofia");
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
