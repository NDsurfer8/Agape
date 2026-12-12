/**
 * The three webhooks, as plain functions (no Firebase types) so they can be tested directly.
 *   POST /voice        a call comes in to the business's Twilio number
 *   POST /voiceStatus  the owner's phone was rung; did they answer?
 *   POST /sms          a customer texts the business's Twilio number
 */
import { randomUUID } from "node:crypto";
import { handleInbound, missedCallText, newConversation } from "./engine.ts";
import type { Llm } from "./llm.ts";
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

async function sendMissedCallText(b: Business, caller: string, d: HandlerDeps): Promise<void> {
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
  return xml(twiml.sayAndHangUp(`Sorry we missed you. We've just sent you a text so we can help right away.`));
}

export async function onVoiceStatus(params: Record<string, string>, d: HandlerDeps): Promise<HandlerResult> {
  const b = await d.store.businessByNumber(params.To ?? "");
  const caller = params.From ?? "";
  if (!b) return xml(twiml.empty());
  if (params.DialCallStatus === "completed" || params.DialCallStatus === "answered") return xml(twiml.empty());
  const hidden = !caller || /anonymous|restricted|unknown/i.test(caller);
  if (!hidden) await sendMissedCallText(b, caller, d);
  return xml(twiml.sayAndHangUp(`Sorry we missed you. We've just sent you a text so we can help right away.`));
}

export async function onSms(params: Record<string, string>, d: HandlerDeps): Promise<HandlerResult> {
  const b = await d.store.businessByNumber(params.To ?? "");
  const from = params.From ?? "";
  if (!b || !b.active || !from) return xml(twiml.empty());

  // Texts from the owner's own phone aren't customer enquiries.
  if (from === b.ownerPhone) return xml(twiml.empty());

  const media: string[] = [];
  const n = Math.min(Number(params.NumMedia ?? 0) || 0, 5);
  for (let i = 0; i < n; i++) {
    const url = params[`MediaUrl${i}`];
    if (url) media.push(url);
  }

  const existing = await d.store.conversation(b.id, from);
  const result = await handleInbound(b, existing, from, params.Body ?? "", media, {
    llm: d.llm,
    now: d.now,
    busy: () => d.store.busy(b.id, new Date(d.now()).toISOString()),
    book: (booking) => d.store.book(booking),
    newId: () => randomUUID(),
  });
  await d.store.saveConversation(b.id, result.conversation);

  for (const alert of result.ownerAlerts) {
    try {
      await d.sms.send(b.twilioNumber, b.ownerPhone, alert);
    } catch (e) {
      d.log?.("owner alert failed", { business: b.id, error: String(e) });
    }
  }
  return xml(result.reply ? twiml.message(result.reply) : twiml.empty());
}
