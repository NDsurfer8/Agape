import { test } from "node:test";
import assert from "node:assert/strict";
import { localParts, slotLabel, zonedToUtc, addDays } from "../src/time.ts";
import { openSlots, pickOptions } from "../src/slots.ts";
import { estimate } from "../src/pricing.ts";
import { poolBusiness, TUESDAY_7AM_HNL } from "./helpers.ts";

test("local wall time converts to the right instant, in a zone without daylight saving", () => {
  assert.equal(new Date(zonedToUtc("2026-12-15", "08:00", "Pacific/Honolulu")).toISOString(), "2026-12-15T18:00:00.000Z");
});

test("daylight saving is respected on both sides of the change", () => {
  // Los Angeles: PDT (UTC-7) in July, PST (UTC-8) in December
  assert.equal(new Date(zonedToUtc("2026-07-01", "09:00", "America/Los_Angeles")).toISOString(), "2026-07-01T16:00:00.000Z");
  assert.equal(new Date(zonedToUtc("2026-12-01", "09:00", "America/Los_Angeles")).toISOString(), "2026-12-01T17:00:00.000Z");
  // The morning the clocks go back (Nov 1 2026): 9am is already PST
  assert.equal(new Date(zonedToUtc("2026-11-01", "09:00", "America/Los_Angeles")).toISOString(), "2026-11-01T17:00:00.000Z");
});

test("local parts and labels read in the business's zone", () => {
  const p = localParts(TUESDAY_7AM_HNL, "Pacific/Honolulu");
  assert.equal(p.date, "2026-12-15");
  assert.equal(p.weekday, "tue");
  assert.equal(slotLabel(zonedToUtc("2026-12-17", "14:00", "Pacific/Honolulu"), "Pacific/Honolulu"), "Thu Dec 17, 2:00 PM");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
});

test("open times follow the opening hours, job length and lead time", () => {
  const b = poolBusiness();
  const slots = openSlots(b, { now: TUESDAY_7AM_HNL, bookings: [] });
  // 7am now + 3h lead time: 8am is too soon; 10am, 12pm and 2pm remain (2h jobs, closing at 4pm)
  const today = slots.filter((s) => localParts(Date.parse(s.start), b.timezone).date === "2026-12-15");
  assert.deepEqual(today.map((s) => s.label), ["Tue Dec 15, 10:00 AM", "Tue Dec 15, 12:00 PM", "Tue Dec 15, 2:00 PM"]);
  // Sunday has no hours
  assert.ok(!slots.some((s) => s.label.startsWith("Sun")));
  // No slot runs past closing
  for (const s of slots) {
    const end = localParts(Date.parse(s.end), b.timezone);
    assert.ok(end.hour * 60 + end.minute <= 16 * 60, s.label);
  }
});

test("booked times are not offered again, and options spread over different days", () => {
  const b = poolBusiness();
  const all = openSlots(b, { now: TUESDAY_7AM_HNL, bookings: [] });
  const taken = all[0]!;
  const after = openSlots(b, { now: TUESDAY_7AM_HNL, bookings: [taken] });
  assert.ok(!after.some((s) => s.start === taken.start));
  const picks = pickOptions(after, b);
  assert.equal(picks.length, 3);
  const days = new Set(picks.map((s) => localParts(Date.parse(s.start), b.timezone).date));
  assert.equal(days.size, 3);
});

test("prices come from the owner's rules, rounded to $5, with minimums", () => {
  const b = poolBusiness();
  const pool = b.services.find((s) => s.id === "pool-clean")!;
  const deck = b.services.find((s) => s.id === "deck-wash")!;
  const repair = b.services.find((s) => s.id === "repair-visit")!;
  assert.equal(estimate(pool)?.text, "$120–$160");
  assert.equal(estimate(deck), null, "needs a size first");
  assert.equal(estimate(deck, 800)?.text, "$200–$280");
  assert.equal(estimate(deck, 100)?.text, "$150", "minimum charge applies");
  assert.equal(estimate(repair, 5), null, "quote on site");
});
