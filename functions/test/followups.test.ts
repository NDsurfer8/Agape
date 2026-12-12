import { test } from "node:test";
import assert from "node:assert/strict";
import { onSms } from "../src/handlers.ts";
import { followUpsJob } from "../src/jobs/followups.ts";
import { runHourly } from "../src/scheduled.ts";
import type { Business, Conversation } from "../src/types.ts";
import { handlerSetup, TUESDAY_7AM_HNL } from "./helpers.ts";

const CALLER = "+18085557777";
const HOUR = 3600000;
/** Tuesday 11 AM in Honolulu. */
const TUESDAY_11AM_HNL = TUESDAY_7AM_HNL + 4 * HOUR;

/** A thread where the assistant quoted a price and offered times `hoursAgo` hours before `now`. */
function quoted(now: number, hoursAgo: number, patch: Partial<Conversation> = {}): Conversation {
  const at = new Date(now - hoursAgo * HOUR).toISOString();
  return {
    customerPhone: CALLER,
    status: "open",
    lead: { name: "Sam", serviceId: "pool-clean", address: "77 Kailua Rd", photos: [] },
    messages: [
      { role: "customer", text: "need my pool cleaned", at },
      { role: "assistant", text: "Pool cleaning usually runs $120–$160. I can book you for: 1) Wed Dec 16, 8:00 AM. Which works?", at },
    ],
    offeredSlots: [{ start: "2026-12-16T18:00:00.000Z", end: "2026-12-16T20:00:00.000Z", label: "Wed Dec 16, 8:00 AM" }],
    createdAt: at,
    updatedAt: at,
    ...patch,
  };
}

/** Setup at Tuesday 11 AM local with one quoted thread saved. */
async function setup(hoursAgo = 24, patch: Partial<Conversation> = {}, business: Partial<Business> = {}) {
  const s = handlerSetup(business);
  s.advance(4 * HOUR);
  await s.store.saveConversation(s.b.id, quoted(TUESDAY_11AM_HNL, hoursAgo, patch));
  const run = async () => runHourly(s.d, [followUpsJob]);
  return { ...s, run };
}

test("follow-up: sent once, with the name and service, and stale times cleared", async () => {
  const { run, sent, store, b } = await setup();
  await run();
  await run();
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.to, CALLER);
  assert.equal(sent[0]!.from, b.twilioNumber);
  assert.equal(
    sent[0]!.body,
    "Hi Sam, just checking in from Aloha Pool Care. Still want to get your pool cleaning on the calendar? Reply with a day that works and I'll send open times.",
  );
  const c = await store.conversation(b.id, CALLER);
  assert.equal(c?.followUpSentAt, new Date(TUESDAY_11AM_HNL).toISOString());
  assert.equal(c?.updatedAt, c?.followUpSentAt);
  assert.deepEqual(c?.offeredSlots, []);
  assert.equal(c?.messages.at(-1)?.text, sent[0]!.body);
});

test("follow-up: no name or service gives a plain greeting", async () => {
  const { run, sent } = await setup(24, { lead: { photos: [] } });
  await run();
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.body, /^Hi, just checking in from Aloha Pool Care\. Still want to get your job on the calendar\?/);
});

test("follow-up: only 20 to 48 hours after the last message", async () => {
  for (const [hours, expected] of [[19, 0], [20, 1], [30, 1], [48, 1], [49, 0]] as const) {
    const { run, sent } = await setup(hours);
    await run();
    assert.equal(sent.length, expected, `${hours} hours`);
  }
});

test("follow-up: not at night, local time", async () => {
  // 7 AM in Honolulu.
  const { run, sent, advance } = await setup(24);
  advance(-4 * HOUR);
  await run();
  assert.equal(sent.length, 0);
  // 6 PM in Honolulu is too late too.
  advance(11 * HOUR);
  await run();
  assert.equal(sent.length, 0);
});

test("follow-up: not when the automation is off or the business is paused", async () => {
  for (const business of [{ automations: undefined }, { automations: { followUps: false } }, { paused: true }]) {
    const { run, sent, store, b } = await setup(24, {}, business);
    if (business.paused) await store.updateOwnerState(b.id, { paused: true });
    await run();
    assert.equal(sent.length, 0, JSON.stringify(business));
  }
});

test("follow-up: never to opted-out, booked, handed-off or already-followed-up threads", async () => {
  const cases: Partial<Conversation>[] = [
    { status: "opted_out" },
    { status: "booked", bookingId: "bk1" },
    { bookingId: "bk1" },
    { status: "handoff" },
    { followUpSentAt: new Date(TUESDAY_11AM_HNL - 30 * HOUR).toISOString() },
    { lead: { name: "Sam", photos: [] }, offeredSlots: [] },
  ];
  for (const patch of cases) {
    const { run, sent } = await setup(24, patch);
    await run();
    assert.equal(sent.length, 0, JSON.stringify(patch));
  }
});

test("follow-up: not when the customer (or the owner) spoke last", async () => {
  for (const role of ["customer", "owner"] as const) {
    const c = quoted(TUESDAY_11AM_HNL, 24);
    c.messages.push({ role, text: "let me check with my wife", at: c.updatedAt });
    const { run, sent } = await setup(24, { messages: c.messages });
    await run();
    assert.equal(sent.length, 0, role);
  }
});

test("follow-up: the customer's reply gets fresh open times, then books", async () => {
  const { b, d, sent, store, advance } = handlerSetup();
  const text = (body: string) => onSms({ To: b.twilioNumber, From: CALLER, Body: body }, d);
  await text("need my pool cleaned");
  await text("77 Kailua Rd");
  const offer = await text("it's Sam");
  assert.match(offer.body, /I can book you for/);

  // Quiet until 9 AM the next day.
  advance(26 * HOUR);
  await runHourly(d, [followUpsJob]);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.body, /^Hi Sam, just checking in/);

  const reply = await text("friday works");
  assert.match(reply.body, /Pool cleaning usually runs \$120–\$160\. I can book you for: 1\) /);
  const c = await store.conversation(b.id, CALLER);
  assert.equal(c?.offeredSlots.length, 3);
  assert.ok(Date.parse(c!.offeredSlots[0]!.start) > TUESDAY_7AM_HNL + 26 * HOUR);

  const booked = await text("2");
  assert.match(booked.body, /You&apos;re booked for/);
  const after = await store.conversation(b.id, CALLER);
  assert.equal(after?.status, "booked");
  assert.equal(after?.offeredSlots.length, 0);
});
