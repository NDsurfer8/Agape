import { test } from "node:test";
import assert from "node:assert/strict";
import type { Booking, Business } from "../src/types.ts";
import { reviewsJob } from "../src/jobs/reviews.ts";
import { runHourly } from "../src/scheduled.ts";
import { newConversation } from "../src/engine.ts";
import { handlerSetup } from "./helpers.ts";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const CUSTOMER = "+18085551234";
/** Honolulu is UTC-10 all year. */
const hnl = (local: string) => Date.parse(`${local}-10:00`);

function booking(b: Business, startLocal: string, hours: number, extra: Partial<Booking> = {}): Booking {
  const start = hnl(startLocal);
  return {
    id: `bk-${start}`,
    businessId: b.id,
    customerPhone: CUSTOMER,
    start: new Date(start).toISOString(),
    end: new Date(start + hours * HOUR).toISOString(),
    label: startLocal,
    name: "Sam Lee",
    photos: [],
    createdAt: new Date(start - 3 * DAY).toISOString(),
    ...extra,
  };
}

/** A setup with one 10 AM–12 PM job on Tue Dec 15, and the clock set by `at`. */
function setup(overrides: Partial<Business> = {}, extra: Partial<Booking> = {}) {
  const s = handlerSetup(overrides);
  const k = booking(s.b, "2026-12-15T10:00:00", 2, extra);
  s.store.bookings.set(`${s.b.id}/${k.start}`, k);
  let now = hnl("2026-12-15T14:00:00");
  const run = async (local?: string) => {
    if (local) now = hnl(local);
    const b = (await s.store.activeBusinesses())[0]!;
    await reviewsJob.run(b, now, { ...s.d, now: () => now });
  };
  return { ...s, k, run };
}

const LINK = "https://g.page/r/EXAMPLE/review";

test("review request goes out once, 2h after the job ends", async () => {
  const { sent, store, b, k, run } = setup();
  await run("2026-12-15T13:00:00");
  assert.equal(sent.length, 0, "not 1 hour after the end");
  await run("2026-12-15T14:00:00");
  await run("2026-12-15T15:00:00");
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.to, CUSTOMER);
  assert.equal(sent[0]!.from, b.twilioNumber);
  assert.equal(sent[0]!.body, `Hi Sam, thanks for choosing Aloha Pool Care! If you were happy with the job, a quick review would mean a lot: ${LINK}`);
  assert.ok(store.bookings.get(`${b.id}/${k.start}`)!.reviewRequestSentAt);
  const convo = await store.conversation(b.id, CUSTOMER);
  assert.equal(convo!.messages.at(-1)!.role, "assistant");
  assert.equal(convo!.messages.at(-1)!.text, sent[0]!.body);
});

test("no name means a plain 'Hi,' and the existing conversation is kept", async () => {
  const { sent, store, b, run } = setup({}, { name: undefined });
  const c = newConversation(CUSTOMER, hnl("2026-12-12T09:00:00"));
  c.messages.push({ role: "customer", text: "pool clean please", at: c.createdAt });
  await store.saveConversation(b.id, c);
  await run();
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.body, /^Hi, thanks for choosing Aloha Pool Care!/);
  const convo = await store.conversation(b.id, CUSTOMER);
  assert.equal(convo!.messages.length, 2);
});

test("a job ending in the evening waits until 9 AM the next day", async () => {
  const s = handlerSetup();
  const k = booking(s.b, "2026-12-15T16:00:00", 2); // ends 6 PM
  s.store.bookings.set(`${s.b.id}/${k.start}`, k);
  const b = (await s.store.activeBusinesses())[0]!;
  for (const local of ["2026-12-15T20:00:00", "2026-12-15T23:00:00", "2026-12-16T03:00:00", "2026-12-16T08:00:00"]) {
    await reviewsJob.run(b, hnl(local), s.d);
  }
  assert.equal(s.sent.length, 0);
  await reviewsJob.run(b, hnl("2026-12-16T09:00:00"), s.d);
  assert.equal(s.sent.length, 1);
});

test("not sent more than 26 hours after the job", async () => {
  const { sent, run } = setup();
  await run("2026-12-16T15:00:00"); // 27h after the end
  assert.equal(sent.length, 0);
});

test("not sent when the automation is off, there is no link, or the business is paused", async () => {
  for (const overrides of [{ automations: undefined }, { automations: { reviews: false } }, { reviewLink: undefined }, { paused: true }] as Array<Partial<Business>>) {
    const { sent, run } = setup(overrides);
    await run();
    assert.equal(sent.length, 0, JSON.stringify(overrides));
  }
});

test("not sent to an opted-out customer, or for a cancelled or rescheduling booking", async () => {
  const opted = setup();
  const c = newConversation(CUSTOMER, hnl("2026-12-12T09:00:00"));
  c.status = "opted_out";
  await opted.store.saveConversation(opted.b.id, c);
  await opted.run();
  assert.equal(opted.sent.length, 0);

  for (const status of ["cancelled", "reschedule_requested"] as const) {
    const { sent, run } = setup({}, { status });
    await run();
    assert.equal(sent.length, 0, status);
  }
  const confirmed = setup({}, { status: "confirmed" });
  await confirmed.run();
  assert.equal(confirmed.sent.length, 1);
});

test("at most one review request per phone every 90 days", async () => {
  // Asked 30 days ago: skipped, and the booking is left unmarked.
  const recent = setup();
  const old = booking(recent.b, "2026-11-15T10:00:00", 2, { reviewRequestSentAt: new Date(hnl("2026-11-15T14:00:00")).toISOString() });
  recent.store.bookings.set(`${recent.b.id}/${old.start}`, old);
  await recent.run();
  assert.equal(recent.sent.length, 0);
  assert.equal(recent.store.bookings.get(`${recent.b.id}/${recent.k.start}`)!.reviewRequestSentAt, undefined);

  // Asked 95 days ago: allowed again.
  const longAgo = setup();
  const older = booking(longAgo.b, "2026-09-11T10:00:00", 2, { reviewRequestSentAt: new Date(hnl("2026-09-11T14:00:00")).toISOString() });
  longAgo.store.bookings.set(`${longAgo.b.id}/${older.start}`, older);
  await longAgo.run();
  assert.equal(longAgo.sent.length, 1);

  // Two jobs for the same phone due in the same run: one text.
  const twice = setup();
  const second = booking(twice.b, "2026-12-15T08:00:00", 1);
  twice.store.bookings.set(`${twice.b.id}/${second.start}`, second);
  await twice.run();
  assert.equal(twice.sent.length, 1);
});

test("runs as part of the hourly jobs", async () => {
  const { sent, d } = setup();
  await runHourly({ ...d, now: () => hnl("2026-12-15T14:00:00") });
  // Other jobs (e.g. the owner's morning list) may also send; exactly one review request goes out.
  assert.equal(sent.filter((m) => m.body.includes("quick review")).length, 1);
});
