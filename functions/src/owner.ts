/**
 * Texts from the owner's own phone to the business number.
 *
 *   PAUSE / RESUME        stop or restart the assistant (customer texts are forwarded while paused)
 *   BLOCK Fri             no new bookings that day (also: today, tomorrow, 12/18, Dec 18)
 *   UNBLOCK Fri           undo a block
 *   STATUS                what's on, what's blocked, and these commands
 *   SEND <text>           send to the customer even if the text looks like a command
 *                         ("Send me a photo" is an ordinary message and is sent whole)
 *   anything else         sent to the customer from the latest alert
 *
 * Short texts that look like a command but aren't one exactly ("Paused", "pause please", "STOP")
 * are never sent to a customer: the owner is asked what they meant instead.
 *
 * The reply to the owner goes back as TwiML, like a customer reply.
 */
import { newConversation } from "./engine.ts";
import type { HandlerDeps } from "./handlers.ts";
import { addDays, dayLabel, localParts, weekdayOf, zonedToUtc } from "./time.ts";
import type { Business, Weekday } from "./types.ts";

const WEEKDAY_WORDS: Record<string, Weekday> = {
  sun: "sun", sunday: "sun",
  mon: "mon", monday: "mon",
  tue: "tue", tues: "tue", tuesday: "tue",
  wed: "wed", weds: "wed", wednesday: "wed",
  thu: "thu", thur: "thu", thurs: "thu", thursday: "thu",
  fri: "fri", friday: "fri",
  sat: "sat", saturday: "sat",
};
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

function month(word: string): number | null {
  const w = word.replace(/\.$/, "");
  const i = w.length >= 3 ? MONTHS.findIndex((m) => m.startsWith(w)) : -1;
  return i >= 0 ? i + 1 : null;
}

function isoDate(y: number, m: number, d: number): string | null {
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return t.toISOString().slice(0, 10);
}

/** Month and day without a year: this year, or next year if that date has passed. */
function nextDate(m: number, d: number, year: string | undefined, today: string): string | null {
  if (year) return isoDate(year.length === 2 ? 2000 + Number(year) : Number(year), m, d);
  const thisYear = isoDate(Number(today.slice(0, 4)), m, d);
  if (thisYear && thisYear >= today) return thisYear;
  return isoDate(Number(today.slice(0, 4)) + 1, m, d);
}

/**
 * Reads a day the way an owner would text it, relative to `today` ("YYYY-MM-DD" in the business's zone).
 * A weekday means the next one, counting today. Returns "YYYY-MM-DD", or null if it can't be read.
 */
export function parseDay(text: string, today: string): string | null {
  let t = text.trim().toLowerCase().replace(/[.!?]+$/, "").replace(/^on\s+/, "");
  if (t === "today") return today;
  if (t === "tomorrow" || t === "tmrw" || t === "tmr") return addDays(today, 1);
  const weekday = WEEKDAY_WORDS[t];
  if (weekday) {
    for (let i = 0; i < 7; i++) if (weekdayOf(addDays(today, i)) === weekday) return addDays(today, i);
  }
  // "Fri Dec 18": the weekday adds nothing once there's a date.
  const lead = t.match(/^([a-z]+),?\s+(.+)$/);
  if (lead && WEEKDAY_WORDS[lead[1]!]) t = lead[2]!;

  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
  m = t.match(/^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}|\d{2}))?$/);
  if (m) return nextDate(Number(m[1]), Number(m[2]), m[3], today);
  m = t.match(/^([a-z]+\.?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?$/);
  if (m && month(m[1]!)) return nextDate(month(m[1]!)!, Number(m[2]), m[3], today);
  m = t.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+\.?)(?:,?\s+(\d{4}))?$/);
  if (m && month(m[2]!)) return nextDate(month(m[2]!)!, Number(m[1]), m[3], today);
  return null;
}

const DAY_EXAMPLES = "e.g. BLOCK Fri, BLOCK tomorrow or BLOCK 12/18";

function status(b: Business, today: string): string {
  const blocked = (b.blockedDates ?? []).filter((d) => d >= today).sort();
  return [
    b.paused ? "The assistant is PAUSED (text RESUME to turn it back on)." : "The assistant is on.",
    blocked.length ? `Blocked: ${blocked.map(dayLabel).join(", ")}.` : "No days blocked.",
    `Commands: PAUSE, RESUME, BLOCK <day>, UNBLOCK <day>, STATUS. Any other text goes to the customer from the latest alert.`,
  ].join(" ");
}

async function bookingsOn(b: Business, date: string, d: HandlerDeps): Promise<number> {
  const from = zonedToUtc(date, "00:00", b.timezone);
  const to = zonedToUtc(addDays(date, 1), "00:00", b.timezone);
  const busy = await d.store.busy(b.id, new Date(from).toISOString());
  return busy.filter((x) => Date.parse(x.start) < to).length;
}

async function relay(b: Business, text: string, media: number, d: HandlerDeps): Promise<string> {
  const to = b.replyTo;
  if (!to) return `There's no customer to reply to yet. ${status(b, localParts(d.now(), b.timezone).date)}`;
  if (!text) return media ? "Only text can be passed on to customers for now." : "";

  const now = d.now();
  const at = new Date(now).toISOString();
  const convo = (await d.store.conversation(b.id, to)) ?? newConversation(to, now);
  const who = convo.lead.name ?? to;
  if (convo.status === "opted_out") return `Not sent: ${who} texted STOP, so they can't be texted from this number.`;

  try {
    await d.sms.send(b.twilioNumber, to, text);
  } catch (e) {
    d.log?.("owner reply failed", { business: b.id, error: String(e) });
    return `Couldn't send that to ${who}. Please try again.`;
  }
  convo.messages.push({ role: "owner", text, at });
  // The owner has stepped in, so the assistant stays out of this conversation.
  if (convo.status === "open") convo.status = "handoff";
  convo.updatedAt = at;
  await d.store.saveConversation(b.id, convo);
  return `Sent to ${who}${media ? " (text only; photos can't be passed on yet)" : ""}.`;
}


/** Carrier opt-out/opt-in words. Twilio acts on these itself, so they're never passed to a customer. */
const CARRIER_WORDS = new Set(["stop", "stopall", "unsubscribe", "cancel", "end", "quit", "revoke", "optout", "start", "unstop", "help", "info"]);

/** Words that start a command, or look like a mistyped one, and the command to suggest. */
const NEAR_COMMANDS: Record<string, string> = {
  pause: "PAUSE", paused: "PAUSE", pausing: "PAUSE",
  resume: "RESUME", resumed: "RESUME", unpause: "RESUME", unpaused: "RESUME",
  status: "STATUS", commands: "STATUS", command: "STATUS", help: "STATUS", menu: "STATUS", stop: "PAUSE",
  block: "BLOCK", blocked: "BLOCK", unblock: "UNBLOCK", unblocked: "UNBLOCK",
};
/** Up to this many words, a text starting with a command word is treated as a (mistyped) command. */
const SHORT_TEXT_WORDS = 3;

/** The lower-cased first word without trailing punctuation, and what follows it. */
function words(text: string) {
  const [first = "", ...rest] = text.split(/\s+/);
  const word = first.toLowerCase().replace(/[.!?,:;]+$/, "");
  const arg = rest.join(" ").replace(/^[.!?,:;\s]+|[.!?]+$/g, "");
  return { first, rest, word, arg };
}

/** Would this text be taken as a command, or held back as a near-miss, instead of being sent? */
function commandLike(text: string): boolean {
  const { word, arg } = words(text);
  return text === "?" || word in NEAR_COMMANDS || (!arg && CARRIER_WORDS.has(word));
}

function suggestion(b: Business, cmd: string): string {
  const who = b.replyTo ? " to the customer" : "";
  const example = cmd === "BLOCK" || cmd === "UNBLOCK" ? `${cmd} <day>, ${DAY_EXAMPLES}` : cmd;
  return `Not sent. Did you mean ${example}? To send it${who} as written, start it with SEND.`;
}

/** Handles a text from the owner's phone. Returns the reply to the owner, or "" for none. */
export async function onOwnerSms(b: Business, body: string, media: number, d: HandlerDeps): Promise<string> {
  const text = body.trim();
  const today = localParts(d.now(), b.timezone).date;
  const { first, rest, word, arg } = words(text);

  // SEND <text>: the owner wants this to reach the customer exactly as written. Only an all-caps
  // SEND, or one in front of something command-like, is dropped: "Send me a photo" is sent whole.
  if (word === "send" && rest.length) {
    const inner = text.slice(first.length).trim();
    if (first === "SEND" || commandLike(inner)) return relay(b, inner, media, d);
  }

  // STOP, START and the like: Twilio handles these for the owner's own number. Never pass them on.
  if (!arg && CARRIER_WORDS.has(word)) {
    // Twilio sends its own confirmation. After STOP, the owner gets no alerts until they text START.
    return "";
  }

  if (!arg && word === "pause") {
    await d.store.updateOwnerState(b.id, { paused: true });
    return "Paused. I won't text customers or book anything until you text RESUME. Their texts will be forwarded to you.";
  }
  if (!arg && word === "resume") {
    await d.store.updateOwnerState(b.id, { paused: false });
    return "Back on. I'll text missed callers and book jobs again.";
  }
  if (!arg && (word === "status" || word === "commands" || text === "?")) return status(b, today);

  if (word === "block" || word === "unblock") {
    const date = parseDay(arg, today);
    // A BLOCK we can't read is never sent on to a customer by mistake.
    if (!date) return `I couldn't tell which day you mean, ${DAY_EXAMPLES}.`;
    if (date < today) return `${dayLabel(date)} has already passed.`;
    const current = (b.blockedDates ?? []).filter((x) => x >= today);
    if (word === "unblock") {
      if (!current.includes(date)) return `${dayLabel(date)} wasn't blocked.`;
      await d.store.updateOwnerState(b.id, { blockedDates: current.filter((x) => x !== date) });
      return `Unblocked ${dayLabel(date)}. It can be booked again.`;
    }
    if (!current.includes(date)) await d.store.updateOwnerState(b.id, { blockedDates: [...current, date].sort() });
    const n = await bookingsOn(b, date, d);
    const existing = n ? ` You already have ${n} booking${n === 1 ? "" : "s"} that day; ${n === 1 ? "it's" : "they're"} unchanged.` : "";
    return `Blocked ${dayLabel(date)}. No new bookings that day.${existing} Text UNBLOCK ${dayLabel(date).slice(4)} to undo.`;
  }

  // Short texts that look like a command (but aren't one exactly) are never sent to a customer.
  const suggest = NEAR_COMMANDS[word];
  if (suggest && rest.length + 1 <= SHORT_TEXT_WORDS) return suggestion(b, suggest);

  return relay(b, text, media, d);
}
