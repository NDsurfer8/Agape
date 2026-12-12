/**
 * Automation: reminders.
 *   - From 5 PM (business time), each customer booked for tomorrow gets one reminder text:
 *     reply 1 to confirm, 2 to change the time.
 *   - From 6 AM, the owner gets one text a day listing today's jobs (none if there are none).
 *   - handleReminderReply() reads the customer's "1" / "2" before the normal conversation engine.
 *
 * All texts here are plain templates; no AI. Opted-out customers are never texted.
 */
import { newConversation } from "../engine.ts";
import type { HandlerDeps } from "../handlers.ts";
import type { Job } from "../scheduled.ts";
import { addDays, localParts, zonedToUtc } from "../time.ts";
import type { Booking, Business } from "../types.ts";

const REMINDER_HOUR = 17;
const MORNING_LIST_HOUR = 6;

/** Bookings starting on a local day ("YYYY-MM-DD"), not cancelled. */
async function bookingsOnDay(b: Business, date: string, d: HandlerDeps): Promise<Booking[]> {
  const from = new Date(zonedToUtc(date, "00:00", b.timezone)).toISOString();
  const to = new Date(zonedToUtc(addDays(date, 1), "00:00", b.timezone)).toISOString();
  const list = await d.store.bookingsStarting(b.id, from, to);
  return list.filter((x) => x.status !== "cancelled");
}

/** "Hi Sam, reminder from Aloha Pool Care: Pool cleaning tomorrow, Thu Dec 17, 10:00 AM. Reply 1 to confirm or 2 to change the time." */
export function reminderText(b: Business, booking: Booking, name?: string): string {
  const hi = name ? `Hi ${name}` : "Hi";
  const what = booking.serviceName ?? "Your appointment";
  return `${hi}, reminder from ${b.name}: ${what} tomorrow, ${booking.label}. Reply 1 to confirm or 2 to change the time.`;
}

async function sendReminders(b: Business, now: number, d: HandlerDeps): Promise<void> {
  const local = localParts(now, b.timezone);
  if (local.hour < REMINDER_HOUR) return;
  const at = new Date(now).toISOString();
  for (const booking of await bookingsOnDay(b, addDays(local.date, 1), d)) {
    if (booking.reminderSentAt) continue;
    const convo = (await d.store.conversation(b.id, booking.customerPhone)) ?? newConversation(booking.customerPhone, now);
    if (convo.status === "opted_out") continue;
    const text = reminderText(b, booking, booking.name ?? convo.lead.name);
    try {
      await d.sms.send(b.twilioNumber, booking.customerPhone, text);
    } catch (e) {
      d.log?.("reminder failed", { business: b.id, booking: booking.start, error: String(e) });
      continue;
    }
    await d.store.updateBooking(b.id, booking.start, { reminderSentAt: at });
    convo.messages.push({ role: "assistant", text, at });
    convo.pendingReminderFor = booking.start;
    convo.updatedAt = at;
    await d.store.saveConversation(b.id, convo);
  }
}

/** The time part of a label: "Thu Dec 17, 10:00 AM" -> "10:00 AM". */
const timeOfLabel = (label: string) => label.split(", ").at(-1) ?? label;

/** "Today's jobs (2):\n10:00 AM · Pool cleaning · Sam · 12 Main St\n..." */
export function morningListText(bookings: Booking[]): string {
  const lines = bookings.map((x) => {
    const parts = [timeOfLabel(x.label), x.serviceName, x.name ?? x.customerPhone, x.address].filter(Boolean);
    const note = x.status === "confirmed" ? " (confirmed)" : x.status === "reschedule_requested" ? " (wants to change)" : "";
    return parts.join(" · ") + note;
  });
  return `Today's jobs (${bookings.length}):\n${lines.join("\n")}`;
}

async function sendMorningList(b: Business, now: number, d: HandlerDeps): Promise<void> {
  const local = localParts(now, b.timezone);
  if (local.hour < MORNING_LIST_HOUR || b.lastMorningListDate === local.date) return;
  const today = await bookingsOnDay(b, local.date, d);
  // Marked first, so a failed send isn't retried every hour all day.
  await d.store.updateOwnerState(b.id, { lastMorningListDate: local.date });
  if (!today.length) return;
  await d.sms.send(b.twilioNumber, b.ownerPhone, morningListText(today));
}

export const remindersJob: Job = {
  name: "reminders",
  async run(b, now, d) {
    if (!b.automations?.reminders || b.paused) return;
    await sendMorningList(b, now, d);
    await sendReminders(b, now, d);
  },
};

const CONFIRM_WORDS = new Set(["1", "yes", "confirm", "confirmed"]);
const CHANGE_WORDS = new Set(["2", "change", "reschedule"]);

/**
 * A customer's reply after a reminder. Only exact short replies count ("1", "Yes!", "change").
 * Returns the reply to send, or null to let the normal engine handle the text.
 * Anything else clears the pending reminder, so a later "1" isn't misread.
 */
export async function handleReminderReply(b: Business, from: string, body: string, d: HandlerDeps): Promise<string | null> {
  if (b.paused) return null;
  const convo = await d.store.conversation(b.id, from);
  if (!convo?.pendingReminderFor || convo.status === "opted_out") return null;
  const word = body.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  const confirm = CONFIRM_WORDS.has(word);
  const change = CHANGE_WORDS.has(word);
  const start = convo.pendingReminderFor;
  delete convo.pendingReminderFor;

  const now = d.now();
  const at = new Date(now).toISOString();
  const [booking] = await d.store.bookingsStarting(b.id, start, new Date(Date.parse(start) + 1).toISOString());
  if ((!confirm && !change) || !booking || booking.customerPhone !== from || booking.status === "cancelled") {
    await d.store.saveConversation(b.id, convo);
    return null;
  }

  let reply: string;
  if (confirm) {
    await d.store.updateBooking(b.id, start, { status: "confirmed" });
    reply = `Thanks, you're confirmed for ${booking.label}. See you then!`;
  } else {
    await d.store.updateBooking(b.id, start, { status: "reschedule_requested" });
    reply = `No problem. ${b.ownerName} will text you to find a new time.`;
    const name = booking.name ?? convo.lead.name;
    const who = name ? `${name} (${from})` : from;
    try {
      await d.sms.send(b.twilioNumber, b.ownerPhone, `${who} wants to change ${booking.label}. Reply here to text them.`);
      if (b.replyTo !== from) await d.store.updateOwnerState(b.id, { replyTo: from });
    } catch (e) {
      d.log?.("owner alert failed", { business: b.id, error: String(e) });
    }
  }
  convo.messages.push({ role: "customer", text: body.trim(), at }, { role: "assistant", text: reply, at });
  convo.updatedAt = at;
  await d.store.saveConversation(b.id, convo);
  return reply;
}
