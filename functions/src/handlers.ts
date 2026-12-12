/**
 * The three webhooks, as plain functions (no Firebase types) so they can be tested directly.
 *   POST /voice        a call comes in to the business's Twilio number
 *   POST /voiceStatus  the owner's phone was rung; did they answer?
 *   POST /sms          a customer (or the owner, see owner.ts) texts the business's Twilio number
 */
import { randomUUID } from "node:crypto";
import { handleInbound, missedCallText, newConversation } from "./engine.ts";
import type { Llm } from "./llm.ts";
import { handleReminderReply } from "./jobs/reminders.ts";
import { onOwnerSms } from "./owner.ts";
import type { Store } from "./store.ts";
import { twiml, type SmsSender } from "./twilio.ts";
import type { Business } from "./types.ts";

export interface HandlerDeps {
  store: Store;
  sms: SmsSender;
  llm: Llm;
  now: () => number;
  /** Public https base of the functions, used for the Dial action URL. */
  baseUrl: string;
  log?: (msg: string, extra?: unknown) => void;
}

export interface HandlerResult {
  status: number;
  body: string;
}

const xml = (body: string): HandlerResult => ({ status: 200, body });
const RING_SECONDS = 18;
/** Don't send the missed-call text again if one went out this recently. */
const MISSED_TEXT_COOLDOWN_MS = 30 * 60000;
const missedCallSay = (b: Business) =>
  b.paused ? `Sorry we missed your call. Please try again a little later.` : `Sorry we missed you. We've just sent you a text so we can help right away.`;

async function sendMissedCallText(b: Business, caller: string, d: HandlerDeps): Promise<void> {
  if (b.paused) return;
  const now = d.now();
  const existing = await d.store.conversation(b.id, caller);
  if (existing?.status === "opted_out") return;
  if (existing?.lastMissedCallTextAt && now - Date.parse(existing.lastMissedCallTextAt) < MISSED_TEXT_COOLDOWN_MS) return;
  // Keep any existing thread: a booked customer who calls again is passed straight to the owner when they reply.
  const convo = existing ?? newConversation(caller, now);
  const text = missedCallText(b);
  convo.messages.push({ role: "assistant", text, at: new Date(now).toISOString() });
  convo.lastMissedCallTextAt = new Date(now).toISOString();
  convo.updatedAt = new Date(now).toISOString();
  await d.store.saveConversation(b.id, convo);
  await d.sms.send(b.twilioNumber, caller, text);
}

export async function onVoice(params: Record<string, string>, d: HandlerDeps): Promise<HandlerResult> {
  const b = await d.store.businessByNumber(params.To ?? "");
  const caller = params.From ?? "";
  if (!b || !b.active) return xml(twiml.sayAndHangUp("Sorry, this number isn't set up yet. Goodbye."));
  const hidden = !caller || /anonymous|restricted|unknown/i.test(caller);
  if (b.callMode === "ring_owner") {
    return xml(twiml.dial(b.ownerPhone, `${d.baseUrl}/voiceStatus`, RING_SECONDS, caller && !hidden ? caller : undefined));
  }
  // missed_only: the owner's line already forwarded this unanswered call here.
  if (!hidden) await sendMissedCallText(b, caller, d);
  return xml(twiml.sayAndHangUp(missedCallSay(b)));
}

export async function onVoiceStatus(params: Record<string, string>, d: HandlerDeps): Promise<HandlerResult> {
  const b = await d.store.businessByNumber(params.To ?? "");
  const caller = params.From ?? "";
  if (!b) return xml(twiml.empty());
  if (params.DialCallStatus === "completed" || params.DialCallStatus === "answered") return xml(twiml.empty());
  const hidden = !caller || /anonymous|restricted|unknown/i.test(caller);
  if (!hidden) await sendMissedCallText(b, caller, d);
  return xml(twiml.sayAndHangUp(missedCallSay(b)));
}

export async function onSms(params: Record<string, string>, d: HandlerDeps): Promise<HandlerResult> {
  const b = await d.store.businessByNumber(params.To ?? "");
  const from = params.From ?? "";
  if (!b || !b.active || !from) return xml(twiml.empty());

  const n = Math.min(Number(params.NumMedia ?? 0) || 0, 5);

  // Texts from the owner's own phone are commands or replies to customers, never enquiries.
  if (from === b.ownerPhone) {
    const reply = await onOwnerSms(b, params.Body ?? "", n, d);
    return xml(reply ? twiml.message(reply) : twiml.empty());
  }

  const media: string[] = [];
  for (let i = 0; i < n; i++) {
    const url = params[`MediaUrl${i}`];
    if (url) media.push(url);
  }

  // "1" / "2" after a day-before reminder. STOP, START and HELP never match, so they still reach the engine.
  const reminderReply = await handleReminderReply(b, from, params.Body ?? "", d);
  if (reminderReply) return xml(twiml.message(reminderReply));

  const existing = await d.store.conversation(b.id, from);
  const result = await handleInbound(b, existing, from, params.Body ?? "", media, {
    llm: d.llm,
    now: d.now,
    busy: () => d.store.busy(b.id, new Date(d.now()).toISOString()),
    book: (booking) => d.store.book(booking),
    newId: () => randomUUID(),
  });
  await d.store.saveConversation(b.id, result.conversation);

  // Every alert is about this customer, so the owner can text back by replying to it.
  const who = result.conversation.lead.name ?? from;
  let alerted = false;
  for (const alert of result.ownerAlerts) {
    try {
      await d.sms.send(b.twilioNumber, b.ownerPhone, `${alert}\n(Reply here to text ${who})`);
      alerted = true;
    } catch (e) {
      d.log?.("owner alert failed", { business: b.id, error: String(e) });
    }
  }
  if (alerted && b.replyTo !== from) await d.store.updateOwnerState(b.id, { replyTo: from });
  return xml(result.reply ? twiml.message(result.reply) : twiml.empty());
}
