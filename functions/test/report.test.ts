import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReport, monthlyReportJob, parseEstimate } from "../src/jobs/report.ts";
import { runHourly } from "../src/scheduled.ts";
import type { Booking, Conversation } from "../src/types.ts";
import { handlerSetup, poolBusiness } from "./helpers.ts";

const HOUR = 3600000;
/** Tue 1 Dec 2026, 9:00 AM in Honolulu (19:00 UTC). */
const DEC1_9AM_HNL = Date.parse("2026-12-01T19:00:00Z");

function convo(phone: string, createdAt: string, opts: { texted?: boolean; replied?: boolean; status?: Conversation["status"] } = {}): Conversation {
  const { texted = true, replied = false, status = "open" } = opts;
  return {
    customerPhone: phone,
    status,
    lead: { photos: [] },
    messages: [
      ...(texted ? [{ role: "assistant" as const, text: "Sorry we missed your call", at: createdAt }] : []),
      ...(replied ? [{ role: "customer" as const, text: "pool is green", at: createdAt }] : []),
    ],
    offeredSlots: [],
    createdAt,
    updatedAt: createdAt,
    ...(texted ? { lastMissedCallTextAt: createdAt } : {}),
  };
}

function booking(start: string, createdAt: string, estimate?: string, status?: Booking["status"]): Booking {
  return {
    id: start, businessId: "aloha-pools", customerPhone: "+18085551234", start, end: start, label: start,
    photos: [], createdAt, ...(estimate ? { estimate } : {}), ...(status ? { status } : {}),
  };
}

test("parseEstimate reads the formats pricing.ts writes", () => {
  assert.deepEqual(parseEstimate("$120–$160"), { low: 120, high: 160 });
  assert.deepEqual(parseEstimate("$1,240–$1,610"), { low: 1240, high: 1610 });
  assert.deepEqual(parseEstimate("$150"), { low: 150, high: 150 });
  assert.equal(parseEstimate(undefined), null);
  assert.equal(parseEstimate("call for quote"), null);
});

test("buildReport counts and sums", () => {
  const b = poolBusiness();
  const at = "2026-11-10T20:00:00Z";
  const convos = [
    convo("+1", at, { replied: true, status: "booked" }),
    convo("+2", at, { replied: true, status: "booked" }),
    convo("+3", at, { replied: true, status: "handoff" }),
    convo("+4", at),
  ];
  const bookings = [
    booking("2026-11-12T18:00:00Z", at, "$120–$160"),
    booking("2026-11-13T18:00:00Z", at, "$1,000–$1,450"),
    booking("2026-11-14T18:00:00Z", at, "$150"),
    booking("2026-11-15T18:00:00Z", at), // quote on site
    booking("2026-11-16T18:00:00Z", at, "$90–$120", "cancelled"),
  ];
  assert.equal(
    buildReport(b, "November", convos, bookings),
    "Aloha Pool Care, November: 4 missed callers got a text, 3 replied, 4 booked. Estimated work booked: $1,270–$1,760. 1 handed to you.",
  );
});

test("buildReport leaves out the estimate and handoffs when there are none", () => {
  const text = buildReport(poolBusiness(), "November", [convo("+1", "2026-11-10T20:00:00Z")], []);
  assert.equal(text, "Aloha Pool Care, November: 1 missed caller got a text, 0 replied, 0 booked.");
});

test("quiet month gets a short friendly text", () => {
  const text = buildReport(poolBusiness(), "November", [], []);
  assert.match(text, /^Aloha Pool Care, November: a quiet month/);
});

test("months follow the business's time zone, not UTC", async () => {
  const { store, b, sent, d } = handlerSetup();
  const save = (c: Conversation) => store.conversations.set(`${b.id}/${c.customerPhone}`, c);
  save(convo("+1", "2026-12-01T09:00:00Z")); // Nov 30, 11 PM in Honolulu: November
  save(convo("+2", "2026-11-01T10:30:00Z")); // Nov 1, 12:30 AM: November
  save(convo("+3", "2026-11-01T09:30:00Z")); // Oct 31, 11:30 PM: October
  save(convo("+4", "2026-12-01T10:30:00Z")); // Dec 1, 12:30 AM: December
  await store.book(booking("2026-12-05T19:00:00Z", "2026-12-01T09:00:00Z", "$120–$160")); // made Nov 30 local
  await store.book(booking("2026-12-06T19:00:00Z", "2026-12-01T10:30:00Z", "$90–$120")); // made Dec 1 local
  await store.book(booking("2026-11-20T19:00:00Z", "2026-11-01T09:30:00Z", "$90–$120")); // made Oct 31 local

  await monthlyReportJob.run(b, DEC1_9AM_HNL, { ...d, now: () => DEC1_9AM_HNL });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.to, b.ownerPhone);
  assert.equal(sent[0]!.body, "Aloha Pool Care, November: 2 missed callers got a text, 0 replied, 1 booked. Estimated work booked: $120–$160.");
});

test("sent once on the 1st, even if the hourly run happens twice", async () => {
  const { store, sent, d } = handlerSetup();
  const t = DEC1_9AM_HNL;
  await runHourly({ ...d, now: () => t }, [monthlyReportJob]);
  await runHourly({ ...d, now: () => t }, [monthlyReportJob]);
  await runHourly({ ...d, now: () => t + HOUR }, [monthlyReportJob]);
  assert.equal(sent.length, 1);
  assert.equal(store.ownerStates.get("aloha-pools")?.lastReportMonth, "2026-11");
});

test("sent even when paused", async () => {
  const { sent, d } = handlerSetup({ paused: true });
  await runHourly({ ...d, now: () => DEC1_9AM_HNL }, [monthlyReportJob]);
  assert.equal(sent.length, 1);
});

test("not before 9 AM, and not on other days", async () => {
  const { sent, d } = handlerSetup();
  for (const t of [DEC1_9AM_HNL - HOUR, DEC1_9AM_HNL - 9 * HOUR, DEC1_9AM_HNL + 24 * HOUR, DEC1_9AM_HNL - 24 * HOUR]) {
    await runHourly({ ...d, now: () => t }, [monthlyReportJob]);
  }
  assert.equal(sent.length, 0);
});

test("January's report covers December of the year before", async () => {
  const { store, sent, d } = handlerSetup();
  const t = Date.parse("2027-01-01T19:00:00Z");
  await runHourly({ ...d, now: () => t }, [monthlyReportJob]);
  assert.match(sent[0]!.body, /, December: /);
  assert.equal(store.ownerStates.get("aloha-pools")?.lastReportMonth, "2026-12");
});

test("off: nothing sent", async () => {
  const { sent, d } = handlerSetup({ automations: { monthlyReport: false } });
  await runHourly({ ...d, now: () => DEC1_9AM_HNL }, [monthlyReportJob]);
  const none = handlerSetup({ automations: undefined });
  await runHourly({ ...none.d, now: () => DEC1_9AM_HNL }, [monthlyReportJob]);
  assert.equal(sent.length + none.sent.length, 0);
});
