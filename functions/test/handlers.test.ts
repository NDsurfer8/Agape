import { test } from "node:test";
import assert from "node:assert/strict";
import { onSms, onVoice, onVoiceStatus } from "../src/handlers.ts";
import { twilioSignature, validTwilioRequest, twiml } from "../src/twilio.ts";
import { handlerSetup as setup } from "./helpers.ts";

const CALLER = "+18085557777";

const sms = (to: string, body: string, extra: Record<string, string> = {}) => ({ To: to, From: CALLER, Body: body, ...extra });

test("Twilio signatures: a correct one passes, any change fails", () => {
  const params = { From: "+1555", To: "+1666", Body: "hi" };
  const sig = twilioSignature("token", "https://example.test/sms", params);
  assert.ok(validTwilioRequest("token", sig, "https://example.test/sms", params));
  assert.ok(!validTwilioRequest("token", sig, "https://example.test/sms", { ...params, Body: "hj" }));
  assert.ok(!validTwilioRequest("other", sig, "https://example.test/sms", params));
  assert.ok(!validTwilioRequest("token", undefined, "https://example.test/sms", params));
});

test("TwiML escapes customer text safely", () => {
  assert.equal(twiml.message(`5 < 6 & "ok"`), `<?xml version="1.0" encoding="UTF-8"?><Response><Message>5 &lt; 6 &amp; &quot;ok&quot;</Message></Response>`);
});

test("an incoming call rings the owner first, with the customer's number shown", async () => {
  const { b, d } = setup();
  const r = await onVoice({ To: b.twilioNumber, From: CALLER }, d);
  assert.match(r.body, /<Dial timeout="18".*action="https:\/\/example\.test\/voiceStatus".*callerId="\+18085557777"><Number>\+18085550100<\/Number>/);
});

test("an answered call does nothing more", async () => {
  const { b, d, sent } = setup();
  const r = await onVoiceStatus({ To: b.twilioNumber, From: CALLER, DialCallStatus: "completed" }, d);
  assert.equal(r.body, twiml.empty());
  assert.equal(sent.length, 0);
});

test("an unanswered call texts the caller once, and not again within 30 minutes", async () => {
  const { b, d, sent, store, advance } = setup();
  const r = await onVoiceStatus({ To: b.twilioNumber, From: CALLER, DialCallStatus: "no-answer" }, d);
  assert.match(r.body, /<Say/);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.to, CALLER);
  assert.match(sent[0]!.body, /Sorry we missed your call/);
  assert.match(sent[0]!.body, /Reply STOP to opt out/);
  await onVoiceStatus({ To: b.twilioNumber, From: CALLER, DialCallStatus: "busy" }, d);
  assert.equal(sent.length, 1);
  advance(31 * 60000);
  await onVoiceStatus({ To: b.twilioNumber, From: CALLER, DialCallStatus: "no-answer" }, d);
  assert.equal(sent.length, 2);
  const convo = await store.conversation(b.id, CALLER);
  assert.equal(convo?.messages.length, 2);
});

test("in missed-only mode every forwarded call gets the text straight away", async () => {
  const { b, d, sent } = setup({ callMode: "missed_only" });
  const r = await onVoice({ To: b.twilioNumber, From: CALLER }, d);
  assert.match(r.body, /<Say/);
  assert.equal(sent.length, 1);
});

test("hidden caller ID: no text is attempted", async () => {
  const { b, d, sent } = setup();
  await onVoiceStatus({ To: b.twilioNumber, From: "anonymous", DialCallStatus: "no-answer" }, d);
  assert.equal(sent.length, 0);
});

test("someone who texted STOP is never sent the missed-call text", async () => {
  const { b, d, sent } = setup();
  await onSms(sms(b.twilioNumber, "STOP"), d);
  await onVoiceStatus({ To: b.twilioNumber, From: CALLER, DialCallStatus: "no-answer" }, d);
  assert.equal(sent.length, 0);
});

test("missed call to booking by text: replies go back as TwiML and the owner gets one summary text", async () => {
  const { b, d, sent, store } = setup();
  await onVoiceStatus({ To: b.twilioNumber, From: CALLER, DialCallStatus: "no-answer" }, d);
  const r1 = await onSms(sms(b.twilioNumber, "need my hot tub cleaned", { NumMedia: "1", MediaUrl0: "https://api.twilio.com/m/9.jpg" }), d);
  assert.match(r1.body, /<Message>What&apos;s the address/);
  await onSms(sms(b.twilioNumber, "77 Kailua Rd"), d);
  const r3 = await onSms(sms(b.twilioNumber, "it's Jo"), d);
  assert.match(r3.body, /\$90–\$120/);
  const r4 = await onSms(sms(b.twilioNumber, "the first one"), d);
  assert.match(r4.body, /You&apos;re booked/);
  const ownerTexts = sent.filter((s) => s.to === b.ownerPhone);
  assert.equal(ownerTexts.length, 1);
  assert.match(ownerTexts[0]!.body, /New booking: Hot tub cleaning · .* · Jo · 77 Kailua Rd · est \$90–\$120/);
  assert.match(ownerTexts[0]!.body, /Photos: https:\/\/api\.twilio\.com\/m\/9\.jpg/);
  assert.equal(store.bookings.size, 1);
  // Hot tub jobs are 60 minutes
  const booking = [...store.bookings.values()][0]!;
  assert.equal(Date.parse(booking.end) - Date.parse(booking.start), 60 * 60000);
});

test("texts from the owner's own phone are never treated as an enquiry; texts to an unknown number are ignored", async () => {
  const { b, d, sent, store } = setup();
  assert.doesNotMatch((await onSms({ To: b.twilioNumber, From: b.ownerPhone, Body: "test" }, d)).body, /What do you need/);
  assert.equal(await store.conversation(b.id, b.ownerPhone), null);
  assert.equal((await onSms({ To: "+19999999999", From: CALLER, Body: "hi" }, d)).body, twiml.empty());
  assert.equal(sent.length, 0);
});

test("a failed owner alert doesn't stop the customer's reply", async () => {
  const { b, d } = setup();
  d.sms = { send: async () => { throw new Error("twilio down"); } };
  const r = await onSms(sms(b.twilioNumber, "talk to a person please"), d);
  assert.match(r.body, /let Mike know/);
});

test("offline demo: a bare name in reply to 'what name' is taken, so it moves on to open times", async () => {
  const { b, d } = setup();
  const CUSTOMER = "+18085550123";
  await onVoiceStatus({ To: b.twilioNumber, From: CUSTOMER, DialCallStatus: "no-answer" }, d);
  const say = async (Body: string) => (await onSms({ To: b.twilioNumber, From: CUSTOMER, Body }, d)).body;
  await say("I need a pool cleaning");
  assert.match(await say("1108 auahai st honolulu hi"), /name/i);
  const next = await say("Noah Duran");
  assert.doesNotMatch(next, /what name/i);
  const convo = await d.store.conversation(b.id, CUSTOMER);
  assert.equal(convo?.lead.name, "Noah");
});
