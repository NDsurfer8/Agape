import { test } from "node:test";
import assert from "node:assert/strict";
import { onSms, onVoiceStatus } from "../src/handlers.ts";
import { parseDay } from "../src/owner.ts";
import { MemoryStore } from "../src/store.ts";
import { handlerSetup as setup, poolBusiness } from "./helpers.ts";

const MARIA = "+18085557777";
const KEN = "+18085558888";
const unxml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

type Setup = ReturnType<typeof setup>;
/** Texts the business as the owner; returns the reply to the owner. */
async function owner({ b, d }: Setup, body: string, extra: Record<string, string> = {}) {
  const r = await onSms({ To: b.twilioNumber, From: b.ownerPhone, Body: body, ...extra }, d);
  return unxml(r.body.match(/<Message>([\s\S]*)<\/Message>/)?.[1] ?? "");
}
/** Texts the business as a customer; returns the reply to them, or null. */
async function customer({ b, d }: Setup, from: string, body: string) {
  const r = await onSms({ To: b.twilioNumber, From: from, Body: body }, d);
  const m = r.body.match(/<Message>([\s\S]*)<\/Message>/);
  return m ? unxml(m[1]!) : null;
}
async function book(s: Setup, from: string, name: string, pick = "1") {
  await customer(s, from, "pool cleaning please");
  await customer(s, from, "12 Main St");
  const offer = await customer(s, from, `I'm ${name}`);
  const booked = await customer(s, from, pick);
  return { offer: offer!, booked: booked! };
}

// The test clock is Tue Dec 15 2026, 7am in Honolulu.

test("owner day words: today, tomorrow, weekdays, dates in several forms", () => {
  const today = "2026-12-15"; // a Tuesday
  const cases: Record<string, string | null> = {
    today: "2026-12-15",
    tomorrow: "2026-12-16",
    "Tue": "2026-12-15",
    "mon": "2026-12-21",
    "Friday": "2026-12-18",
    "on sat.": "2026-12-19",
    "12/18": "2026-12-18",
    "1/5": "2027-01-05",
    "12/14": "2027-12-14",
    "12/14/2026": "2026-12-14",
    "12-24-27": "2027-12-24",
    "Dec 18th": "2026-12-18",
    "december 31": "2026-12-31",
    "18 Dec": "2026-12-18",
    "Fri Dec 18": "2026-12-18",
    "Jan 2, 2027": "2027-01-02",
    "2027-02-01": "2027-02-01",
    "2/30": null,
    "13/1": null,
    "someday": null,
    "": null,
    "next week": null,
  };
  for (const [text, want] of Object.entries(cases)) assert.equal(parseDay(text, today), want, text);
});

test("PAUSE: no missed-call texts or bot replies; customer texts go to the owner; RESUME turns it back on", async () => {
  const s = setup();
  const { b, d, sent } = s;
  assert.match(await owner(s, "Pause"), /^Paused/);

  const call = await onVoiceStatus({ To: b.twilioNumber, From: MARIA, DialCallStatus: "no-answer" }, d);
  assert.match(call.body, /try again a little later/);
  assert.equal(sent.length, 0, "no missed-call text while paused");

  assert.equal(await customer(s, MARIA, "my pool is green"), null);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.to, b.ownerPhone);
  assert.match(sent[0]!.body, /^Message from \+18085557777 \(assistant paused\): "my pool is green"\n\(Reply here to text \+18085557777\)$/);

  assert.match(await owner(s, "RESUME"), /^Back on/);
  await onVoiceStatus({ To: b.twilioNumber, From: KEN, DialCallStatus: "no-answer" }, d);
  assert.match(sent.at(-1)!.body, /Sorry we missed your call/);
  assert.equal(sent.at(-1)!.to, KEN);
});

test("STOP is still recorded while paused", async () => {
  const s = setup();
  await owner(s, "PAUSE");
  await customer(s, MARIA, "STOP");
  assert.equal((await s.store.conversation(s.b.id, MARIA))?.status, "opted_out");
  assert.equal(s.sent.length, 0, "an opt-out isn't forwarded");
});

test("a longer text that starts with 'pause' goes to the customer, not taken as a command", async () => {
  const s = setup();
  await book(s, MARIA, "Maria");
  assert.match(await owner(s, "Pause the weekly service until January please"), /^Sent to Maria/);
  assert.equal(s.store.ownerStates.get(s.b.id)?.paused, undefined);
  assert.equal(s.sent.at(-1)!.to, MARIA);
});

test("BLOCK a day: no times offered that day, existing bookings kept, UNBLOCK undoes it", async () => {
  const s = setup();
  // Maria books Wed Dec 16 (the 2nd option)
  const { offer } = await book(s, MARIA, "Maria", "2");
  assert.match(offer, /2\) Wed Dec 16/);
  assert.equal(s.store.bookings.size, 1);

  const reply = await owner(s, "block wed");
  assert.match(reply, /^Blocked Wed Dec 16\. No new bookings that day\. You already have 1 booking that day; it's unchanged\. Text UNBLOCK Dec 16 to undo\.$/);
  assert.equal(s.store.bookings.size, 1);

  await customer(s, KEN, "pool cleaning");
  await customer(s, KEN, "5 Beach Rd");
  const kenOffer = (await customer(s, KEN, "I'm Ken"))!;
  assert.doesNotMatch(kenOffer, /Wed/);
  assert.match(kenOffer, /Tue Dec 15.*Thu Dec 17/);

  assert.match(await owner(s, "status"), /Blocked: Wed Dec 16\./);
  assert.match(await owner(s, "UNBLOCK Dec 16"), /^Unblocked Wed Dec 16/);
  assert.match(await owner(s, "UNBLOCK Dec 16"), /wasn't blocked/);
  assert.match(await owner(s, "STATUS"), /No days blocked/);
});

test("a time offered before the day was blocked can't be booked afterwards", async () => {
  const s = setup();
  await customer(s, MARIA, "pool cleaning please");
  await customer(s, MARIA, "12 Main St");
  assert.match((await customer(s, MARIA, "I'm Maria"))!, /2\) Wed Dec 16/);
  await owner(s, "BLOCK 12/16");
  const reply = (await customer(s, MARIA, "2"))!;
  assert.match(reply, /just taken/);
  assert.doesNotMatch(reply, /Wed/);
  assert.equal(s.store.bookings.size, 0);
});

test("BLOCK with a day it can't read, or one that's passed, is answered and never sent to a customer", async () => {
  const s = setup();
  await book(s, MARIA, "Maria");
  const before = s.sent.length;
  assert.match(await owner(s, "Block off the afternoon for her"), /couldn't tell which day/);
  assert.match(await owner(s, "BLOCK 12/1/2026"), /already passed/);
  assert.equal(s.sent.length, before);
  assert.equal(s.store.ownerStates.get(s.b.id)?.blockedDates, undefined);
});

test("replying to a booking alert texts that customer, and is kept in their conversation", async () => {
  const s = setup();
  const { b, sent, store } = s;
  await book(s, MARIA, "Maria");
  const alert = sent.find((x) => x.to === b.ownerPhone)!;
  assert.match(alert.body, /^New booking: Pool cleaning .*\n\(Reply here to text Maria\)$/);

  assert.equal(await owner(s, "Thanks Maria, I'll bring extra chlorine!"), "Sent to Maria.");
  assert.deepEqual(sent.at(-1), { from: b.twilioNumber, to: MARIA, body: "Thanks Maria, I'll bring extra chlorine!" });
  const convo = (await store.conversation(b.id, MARIA))!;
  assert.equal(convo.messages.at(-1)!.role, "owner");
  assert.equal(convo.status, "booked");

  // Her answer goes to the owner, and replying again reaches her
  await customer(s, MARIA, "great thank you");
  assert.match(sent.at(-1)!.body, /^Message from Maria .*"great thank you"/);
  assert.equal(await owner(s, "See you then"), "Sent to Maria.");
});

test("the reply goes to whoever the latest alert was about", async () => {
  const s = setup();
  await book(s, MARIA, "Maria");
  await book(s, KEN, "Ken");
  assert.equal(await owner(s, "Hi Ken, gate code?"), "Sent to Ken.");
  assert.equal(s.sent.at(-1)!.to, KEN);
});

test("owner replies: nobody to reply to yet, customer opted out, photo-only texts", async () => {
  const s = setup();
  assert.match(await owner(s, "hello?"), /no customer to reply to yet.*Commands: PAUSE, RESUME/);
  assert.equal(s.sent.length, 0);

  await book(s, MARIA, "Maria");
  assert.match(await owner(s, "", { NumMedia: "1", MediaUrl0: "https://api.twilio.com/m/1.jpg" }), /Only text/);
  await customer(s, MARIA, "STOP");
  const before = s.sent.length;
  assert.match(await owner(s, "Are we still on?"), /^Not sent: Maria texted STOP/);
  assert.equal(s.sent.length, before);
});

test("a failed send is reported to the owner", async () => {
  const s = setup();
  await book(s, MARIA, "Maria");
  s.d.sms = { send: async () => { throw new Error("twilio down"); } };
  assert.match(await owner(s, "See you soon"), /Couldn't send that to Maria/);
  const convo = (await s.store.conversation(s.b.id, MARIA))!;
  assert.notEqual(convo.messages.at(-1)!.role, "owner");
});

test("once the owner has replied during a pause, the assistant stays out of that conversation after RESUME", async () => {
  const s = setup();
  await owner(s, "PAUSE");
  await customer(s, MARIA, "need my pool cleaned");
  assert.equal(await owner(s, "Hi! This is Mike, I can come Thursday"), "Sent to +18085557777.");
  await owner(s, "RESUME");
  const reply = await customer(s, MARIA, "Thursday works");
  assert.match(reply!, /passed this to Mike/);
  assert.equal(s.store.bookings.size, 0);
});

test("re-saving the business settings doesn't undo the owner's PAUSE or BLOCK", async () => {
  const store = new MemoryStore();
  const b = poolBusiness();
  await store.saveBusiness(b);
  await store.updateOwnerState(b.id, { paused: true, blockedDates: ["2026-12-18"] });
  await store.saveBusiness({ ...b, jobMinutes: 90, paused: false });
  const loaded = (await store.businessByNumber(b.twilioNumber))!;
  assert.equal(loaded.jobMinutes, 90);
  assert.equal(loaded.paused, true);
  assert.deepEqual(loaded.blockedDates, ["2026-12-18"]);
});

test("short texts that look like commands are never sent to a customer: the owner is asked instead", async () => {
  const s = setup();
  await book(s, MARIA, "Maria");
  const before = s.sent.length;
  for (const t of ["Paused", "pause please", "pls pause", "resume now", "blocked fri", "unblocked", "help me", "stop texting"]) {
    const reply = await owner(s, t);
    if (t === "pls pause") {
      // Doesn't start with a command word: it's a normal message to the customer.
      assert.match(reply, /^Sent to Maria/, t);
      continue;
    }
    assert.match(reply, /^Not sent\. Did you mean (PAUSE|RESUME|STATUS|BLOCK|UNBLOCK)/, t);
    assert.match(reply, /start it with SEND/, t);
  }
  assert.equal(s.sent.slice(before).filter((x) => x.to === MARIA).length, 1, "only 'pls pause' reached Maria");
  assert.equal(s.store.ownerStates.get(s.b.id)?.paused, undefined, "nothing was paused by a near-miss");
});

test("commands work with punctuation and any capitals", async () => {
  const s = setup();
  assert.match(await owner(s, "Status?"), /The assistant is on/);
  assert.match(await owner(s, "pause."), /^Paused/);
  assert.match(await owner(s, "Resume!"), /^Back on/);
  assert.match(await owner(s, "BLOCK fri."), /^Blocked Fri Dec 18/);
});

test("STOP, START, HELP and other carrier words from the owner are never passed to a customer", async () => {
  const s = setup();
  await book(s, MARIA, "Maria");
  const before = s.sent.length;
  for (const t of ["STOP", "stop.", "Cancel", "END", "quit", "START", "unstop", "HELP", "info"]) {
    assert.equal(await owner(s, t), "", t);
  }
  assert.equal(s.sent.length, before);
});

test("SEND passes a command-looking text to the customer as written", async () => {
  const s = setup();
  await book(s, MARIA, "Maria");
  assert.match(await owner(s, "SEND Paused for now, back Monday"), /^Sent to Maria/);
  assert.equal(s.sent.at(-1)!.to, MARIA);
  assert.equal(s.sent.at(-1)!.body, "Paused for now, back Monday");
  assert.equal(s.store.ownerStates.get(s.b.id)?.paused, undefined);
});

test("an ordinary message that starts with 'Send' reaches the customer whole", async () => {
  const s = setup();
  await book(s, MARIA, "Maria");
  assert.match(await owner(s, "Send me a photo of the pump please"), /^Sent to Maria/);
  assert.equal(s.sent.at(-1)!.body, "Send me a photo of the pump please");
  assert.match(await owner(s, "SEND hi there"), /^Sent to Maria/);
  assert.equal(s.sent.at(-1)!.body, "hi there");
  assert.match(await owner(s, "Send pause please"), /^Sent to Maria/);
  assert.equal(s.sent.at(-1)!.body, "pause please");
});

test("a bare '?' shows the status and isn't sent to the customer", async () => {
  const s = setup();
  await book(s, MARIA, "Maria");
  const before = s.sent.length;
  assert.match(await owner(s, "?"), /The assistant is on/);
  assert.equal(s.sent.length, before);
});
