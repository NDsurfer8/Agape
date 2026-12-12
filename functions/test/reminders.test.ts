import { test } from "node:test";
import assert from "node:assert/strict";
import { onSms } from "../src/handlers.ts";
import { remindersJob } from "../src/jobs/reminders.ts";
import { newConversation } from "../src/engine.ts";
import type { Booking, Business } from "../src/types.ts";
import { handlerSetup } from "./helpers.ts";

const SAM = "+18085557777";
/** Tue Dec 15, 5:00 PM in Honolulu. */
const TUE_5PM = Date.parse("2026-12-16T03:00:00Z");
/** Wed Dec 16, 6:00 AM in Honolulu. */
const WED_6AM = Date.parse("2026-12-16T16:00:00Z");
/** Wed Dec 16, 10:00 AM in Honolulu. */
const WED_10AM = "2026-12-16T20:00:00.000Z";

function booking(overrides: Partial<Booking> = {}): Booking {
  return {
    id: "bk1", businessId: "aloha-pools", customerPhone: SAM,
    start: WED_10AM, end: "2026-12-16T22:00:00.000Z", label: "Wed Dec 16, 10:00 AM",
    serviceId: "pool-clean", serviceName: "Pool cleaning", name: "Sam", address: "12 Kailua Rd",
    photos: [], createdAt: "2026-12-10T00:00:00.000Z", ...overrides,
  };
}

/** A business with one booking for Wednesday, the clock set to `at`. */
async function setup(at: number, b: Partial<Business> = {}, bk: Partial<Booking> = {}) {
  const s = handlerSetup(b);
  s.advance(at - s.d.now());
  await s.store.book(booking(bk));
  const run = () => remindersJob.run(s.b, s.d.now(), s.d);
  return { ...s, run };
}

/** As runHourly does: the business with its owner state merged in. */
async function fresh(s: Awaited<ReturnType<typeof setup>>) {
  return (await s.store.activeBusinesses())[0]!;
}

test("the day-before reminder goes out once, from 5 PM", async () => {
  const s = await setup(TUE_5PM - 3600000);
  await s.run();
  assert.equal(s.sent.length, 0, "not before 5 PM");
  s.advance(3600000);
  await s.run();
  await s.run();
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0]!.to, SAM);
  assert.equal(s.sent[0]!.body, "Hi Sam, reminder from Aloha Pool Care: Pool cleaning tomorrow, Wed Dec 16, 10:00 AM. Reply 1 to confirm or 2 to change the time.");
  const [bk] = await s.store.bookingsStarting(s.b.id, WED_10AM, "2026-12-17T00:00:00Z");
  assert.ok(bk!.reminderSentAt);
  const convo = await s.store.conversation(s.b.id, SAM);
  assert.equal(convo?.pendingReminderFor, WED_10AM);
  assert.equal(convo?.messages.at(-1)?.text, s.sent[0]!.body);
});

test("no reminder when the automation is off, the business is paused, the customer opted out, or the booking is cancelled", async () => {
  const off = await setup(TUE_5PM, { automations: {} });
  await off.run();
  const paused = await setup(TUE_5PM, { paused: true });
  await paused.run();
  const cancelled = await setup(TUE_5PM, {}, { status: "cancelled" });
  await cancelled.run();
  const optedOut = await setup(TUE_5PM);
  await optedOut.store.saveConversation(optedOut.b.id, { ...newConversation(SAM, TUE_5PM), status: "opted_out" });
  await optedOut.run();
  for (const s of [off, paused, cancelled, optedOut]) assert.equal(s.sent.length, 0);
});

test("the owner gets today's jobs once a day, from 6 AM, and nothing on a day with none", async () => {
  const s = await setup(WED_6AM - 3600000);
  await s.store.book(booking({ id: "bk2", customerPhone: "+18085558888", start: "2026-12-17T00:00:00.000Z", end: "2026-12-17T02:00:00.000Z", label: "Wed Dec 16, 2:00 PM", name: "Lee", address: "5 Pali Hwy", serviceName: "Hot tub cleaning" }));
  await remindersJob.run(await fresh(s), s.d.now(), s.d);
  assert.equal(s.sent.length, 0, "not before 6 AM");
  s.advance(3600000);
  await remindersJob.run(await fresh(s), s.d.now(), s.d);
  await remindersJob.run(await fresh(s), s.d.now(), s.d);
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0]!.to, s.b.ownerPhone);
  assert.equal(s.sent[0]!.body, "Today's jobs (2):\n10:00 AM · Pool cleaning · Sam · 12 Kailua Rd\n2:00 PM · Hot tub cleaning · Lee · 5 Pali Hwy");

  // Thursday morning: no jobs, no text.
  s.advance(24 * 3600000);
  await remindersJob.run(await fresh(s), s.d.now(), s.d);
  assert.equal(s.sent.length, 1);
});

async function reminded() {
  const s = await setup(TUE_5PM);
  await s.run();
  s.sent.length = 0;
  s.advance(600000);
  const reply = (body: string) => onSms({ To: s.b.twilioNumber, From: SAM, Body: body }, s.d);
  const bk = async () => (await s.store.bookingsStarting(s.b.id, WED_10AM, "2026-12-17T00:00:00Z"))[0]!;
  return { ...s, reply, bk };
}

test("replying 1 confirms the booking", async () => {
  const s = await reminded();
  const r = await s.reply("1");
  assert.match(r.body, /Thanks, you&apos;re confirmed for Wed Dec 16, 10:00 AM\. See you then!/);
  assert.equal((await s.bk()).status, "confirmed");
  assert.equal((await s.store.conversation(s.b.id, SAM))?.pendingReminderFor, undefined);
  assert.equal(s.sent.length, 0);
});

test("'Yes!' also confirms", async () => {
  const s = await reminded();
  await s.reply(" Yes! ");
  assert.equal((await s.bk()).status, "confirmed");
});

test("replying 2 asks for a change: the owner is alerted and their next text goes to the customer", async () => {
  const s = await reminded();
  const r = await s.reply("Change.");
  assert.match(r.body, /Mike will text you to find a new time/);
  assert.equal((await s.bk()).status, "reschedule_requested");
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0]!.to, s.b.ownerPhone);
  assert.equal(s.sent[0]!.body, `Sam (${SAM}) wants to change Wed Dec 16, 10:00 AM. Reply here to text them.`);
  assert.equal(s.store.ownerStates.get(s.b.id)?.replyTo, SAM);
});

test("any other reply goes to the normal engine and clears the pending reminder", async () => {
  const s = await reminded();
  const r = await s.reply("can you also check the filter?");
  assert.doesNotMatch(r.body, /confirmed/);
  assert.equal((await s.bk()).status, undefined);
  const convo = await s.store.conversation(s.b.id, SAM);
  assert.equal(convo?.pendingReminderFor, undefined);
  assert.ok(convo?.messages.some((m) => m.role === "customer" && m.text === "can you also check the filter?"));
  // A later "1" is no longer read as a confirmation.
  await s.reply("1");
  assert.equal((await s.bk()).status, undefined);
});

test("STOP after a reminder still opts the customer out", async () => {
  const s = await reminded();
  const r = await s.reply("STOP");
  assert.doesNotMatch(r.body, /<Message>/);
  assert.equal((await s.store.conversation(s.b.id, SAM))?.status, "opted_out");
  assert.equal((await s.bk()).status, undefined);
});
