import { test } from "node:test";
import assert from "node:assert/strict";
import { checkedReply, handleInbound, plainText } from "../src/engine.ts";
import { RuleLlm } from "../src/llm.ts";
import type { Conversation } from "../src/types.ts";
import { ScriptedLlm, memoryDeps, poolBusiness, TUESDAY_7AM_HNL } from "./helpers.ts";

const PHONE = "+18085551234";

async function chat(messages: string[], llm = new RuleLlm(), b = poolBusiness()) {
  const { deps, bookings } = memoryDeps(llm);
  let convo: Conversation | null = null;
  const replies: Array<string | null> = [];
  const alerts: string[] = [];
  for (const m of messages) {
    const r = await handleInbound(b, convo, PHONE, m, [], deps);
    convo = r.conversation;
    replies.push(r.reply);
    alerts.push(...r.ownerAlerts);
  }
  return { convo: convo!, replies, alerts, bookings };
}

test("a full conversation: asks for what's missing, offers 3 real times with the owner's price, books, alerts the owner", async () => {
  const { convo, replies, alerts, bookings } = await chat([
    "hi my pool is turning green",
    "123 Kahala Ave",
    "I'm Maria",
    "2",
  ]);
  assert.match(replies[0]!, /address/i);
  assert.match(replies[1]!, /name/i);
  assert.match(replies[2]!, /\$120–\$160/);
  assert.match(replies[2]!, /1\) .* 2\) .* 3\) /);
  assert.match(replies[3]!, /You're booked for .* at 123 Kahala Ave/);
  assert.equal(convo.status, "booked");
  assert.equal(bookings.length, 1);
  assert.equal(bookings[0]!.name, "Maria");
  assert.equal(bookings[0]!.estimate, "$120–$160");
  assert.equal(alerts.length, 1);
  assert.match(alerts[0]!, /^New booking: Pool cleaning · .* · Maria · 123 Kahala Ave · est \$120–\$160 · \+18085551234/);
});

test("per-unit services ask for a size before quoting", async () => {
  const { replies } = await chat(["can you pressure wash my pool deck", "about 800 sq ft", "45 Lanikai Way", "this is Ken"]);
  assert.match(replies[0]!, /square feet/);
  assert.match(replies[3]!, /\$200–\$280/);
});

test("quote-only services offer times without inventing a price", async () => {
  const { replies } = await chat(["my pump is broken", "9 Hawaii Kai Dr", "I'm Lee"]);
  assert.match(replies[2]!, /Mike will confirm the price on site/);
  assert.doesNotMatch(replies[2]!, /\$/);
});

test("STOP opts out silently and nothing more is sent; START opts back in", async () => {
  const { deps } = memoryDeps(new RuleLlm());
  const b = poolBusiness();
  let r = await handleInbound(b, null, PHONE, "pool cleaning please", [], deps);
  r = await handleInbound(b, r.conversation, PHONE, "STOP", [], deps);
  assert.equal(r.reply, null);
  assert.equal(r.conversation.status, "opted_out");
  r = await handleInbound(b, r.conversation, PHONE, "hello?", [], deps);
  assert.equal(r.reply, null);
  r = await handleInbound(b, r.conversation, PHONE, "start", [], deps);
  assert.equal(r.conversation.status, "open");
});

test("asking for a person hands over to the owner, and later messages are forwarded with one acknowledgement", async () => {
  const { convo, replies, alerts } = await chat(["pool cleaning", "can I talk to a real person", "hello??", "anyone?"]);
  assert.equal(convo.status, "handoff");
  assert.match(replies[1]!, /let Mike know/);
  assert.match(replies[2]!, /passed this to Mike/);
  assert.equal(replies[3], null, "acknowledged only once");
  assert.equal(alerts.length, 3);
  assert.match(alerts[0]!, /Customer asked for you/);
});

test("if the AI can't read a message, the owner is told and the customer gets a polite holding reply", async () => {
  const llm = new ScriptedLlm([new Error("timeout")]);
  const { deps } = memoryDeps(llm);
  const r = await handleInbound(poolBusiness(), null, PHONE, "hi", [], deps);
  assert.equal(r.conversation.status, "handoff");
  assert.match(r.reply!, /Mike/);
  assert.equal(r.ownerAlerts.length, 1);
});

test("a time taken by someone else meanwhile is not double-booked: fresh times are offered", async () => {
  const b = poolBusiness();
  const llm = new RuleLlm();
  const { deps, bookings } = memoryDeps(llm);
  // Customer A gets offered times
  let a = await handleInbound(b, null, "+1111", "pool cleaning", [], deps);
  a = await handleInbound(b, a.conversation, "+1111", "1 Main St", [], deps);
  a = await handleInbound(b, a.conversation, "+1111", "I'm Amy", [], deps);
  // Customer B gets the same offers and books the first one
  let c = await handleInbound(b, null, "+2222", "pool cleaning", [], deps);
  c = await handleInbound(b, c.conversation, "+2222", "2 Main St", [], deps);
  c = await handleInbound(b, c.conversation, "+2222", "I'm Ben", [], deps);
  c = await handleInbound(b, c.conversation, "+2222", "1", [], deps);
  assert.equal(c.conversation.status, "booked");
  // A now picks the same first time
  a = await handleInbound(b, a.conversation, "+1111", "1", [], deps);
  assert.equal(a.conversation.status, "open");
  assert.match(a.reply!, /just taken/);
  assert.equal(bookings.length, 1);
  assert.ok(!a.conversation.offeredSlots.some((s) => s.start === bookings[0]!.start));
});

test("photos are kept and passed to the owner with the booking", async () => {
  const { deps, bookings } = memoryDeps(new RuleLlm());
  const b = poolBusiness();
  let r = await handleInbound(b, null, PHONE, "green pool", ["https://api.twilio.com/m/1.jpg"], deps);
  r = await handleInbound(b, r.conversation, PHONE, "5 Ala Moana Blvd", [], deps);
  r = await handleInbound(b, r.conversation, PHONE, "I'm Sam", [], deps);
  r = await handleInbound(b, r.conversation, PHONE, "3", [], deps);
  assert.deepEqual(bookings[0]!.photos, ["https://api.twilio.com/m/1.jpg"]);
  assert.match(r.ownerAlerts[0]!, /Photos: https:\/\/api\.twilio\.com\/m\/1\.jpg/);
});

test("the AI's wording is used only when it keeps the times and adds no new price", () => {
  const b = poolBusiness();
  const slots = [
    { start: "2026-12-15T20:00:00Z", end: "2026-12-15T22:00:00Z", label: "Tue Dec 15, 10:00 AM" },
    { start: "2026-12-16T18:00:00Z", end: "2026-12-16T20:00:00Z", label: "Wed Dec 16, 8:00 AM" },
  ];
  const step = { kind: "offer" as const, serviceName: "Pool cleaning", estimate: "$120–$160", slots };
  const plain = plainText(step, b);
  const good = "Pool cleaning is usually $120–$160. I can do Tue Dec 15, 10:00 AM or Wed Dec 16, 8:00 AM. Which works?";
  assert.equal(checkedReply(good, plain, step), good);
  assert.equal(checkedReply("Only $99 today! Tue Dec 15, 10:00 AM or Wed Dec 16, 8:00 AM", plain, step), plain, "invented price");
  assert.equal(checkedReply("Pool cleaning is $120–$160. I can do Tuesday morning.", plain, step), plain, "dropped a time");
  assert.equal(checkedReply("", plain, step), plain);
  assert.equal(checkedReply("x".repeat(600), plain, step), plain);
});

test("the AI is asked to answer customer questions, with the owner's FAQ, while still asking for the next detail", async () => {
  const llm = new ScriptedLlm([{ serviceId: "pool-clean", question: "do you come to Kailua?" }]);
  const { deps } = memoryDeps(llm);
  await handleInbound(poolBusiness(), null, PHONE, "do you clean pools in Kailua?", [], deps);
  assert.equal(llm.replies[0]!.question, "do you come to Kailua?");
  assert.equal(llm.replies[0]!.step.kind, "ask");
});

test("very long conversations go to the owner instead of looping", async () => {
  const msgs = ["pool cleaning", ...Array.from({ length: 26 }, () => "hmm not sure")];
  const { convo, alerts } = await chat(msgs);
  assert.equal(convo.status, "handoff");
  assert.ok(alerts.some((a) => /Long conversation/.test(a)));
});

test("the time used is the business's clock (sanity on the test clock)", () => {
  assert.equal(new Date(TUESDAY_7AM_HNL).toISOString(), "2026-12-15T17:00:00.000Z");
});

test("offline demo rules don't mistake 'it's at 12 Main St' for a name", async () => {
  const { replies } = await chat(["green pool", "it's at 1450 Ala Moana Blvd", "it's Maria"]);
  assert.match(replies[1]!, /name/i);
  assert.match(replies[2]!, /\$120–\$160/);
});
