/**
 * Monthly "calls rescued" report. On the 1st of each month, at the first hourly run at or after
 * 9 AM in the business's time zone, the owner gets one text summing up the previous month.
 * Sent even when paused (it goes to the owner, not a customer). Plain code, no AI.
 *
 * Limitations: conversations are found by when they were last updated (from the month's start),
 * then kept if created in the month. Bookings are found by start time over a wide window
 * (60 days before the month to 120 days after it), then kept if created in the month, so a
 * booking made for a job further out than that is missed.
 */
import type { Job } from "../scheduled.ts";
import type { Booking, Business, Conversation } from "../types.ts";
import { addDays, localParts, zonedToUtc } from "../time.ts";

const SEND_HOUR = 9;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const money = (n: number) => `$${n.toLocaleString("en-US")}`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Reads "$120–$160" or "$150" (as pricing.ts writes them). Null for anything else. */
export function parseEstimate(text: string | undefined): { low: number; high: number } | null {
  const m = text?.trim().match(/^\$([\d,]+)(?:\s*[–-]\s*\$([\d,]+))?$/);
  if (!m) return null;
  const low = Number(m[1]!.replace(/,/g, ""));
  const high = m[2] === undefined ? low : Number(m[2].replace(/,/g, ""));
  return Number.isFinite(low) && Number.isFinite(high) ? { low, high } : null;
}

/**
 * The report text. `conversations` and `bookings` must already be limited to those created in
 * the month; cancelled bookings are left out here.
 */
export function buildReport(b: Business, monthLabel: string, conversations: Conversation[], bookings: Booking[]): string {
  const texted = conversations.filter((c) => c.lastMissedCallTextAt);
  const replied = texted.filter((c) => c.messages.some((m) => m.role === "customer")).length;
  const booked = bookings.filter((x) => x.status !== "cancelled");
  const handoffs = conversations.filter((c) => c.status === "handoff").length;

  if (texted.length === 0 && booked.length === 0 && handoffs === 0) {
    return `${b.name}, ${monthLabel}: a quiet month, no missed calls to rescue. We'll keep watching the phone for you.`;
  }

  let low = 0, high = 0, priced = 0;
  for (const x of booked) {
    const e = parseEstimate(x.estimate);
    if (!e) continue;
    low += e.low;
    high += e.high;
    priced++;
  }
  const parts = [
    `${b.name}, ${monthLabel}: ${plural(texted.length, "missed caller", "missed callers")} got a text, ${replied} replied, ${booked.length} booked.`,
  ];
  if (priced > 0) parts.push(`Estimated work booked: ${low === high ? money(low) : `${money(low)}–${money(high)}`}.`);
  if (handoffs > 0) parts.push(`${handoffs} handed to you.`);
  return parts.join(" ");
}

export const monthlyReportJob: Job = {
  name: "monthlyReport",
  async run(b, now, d) {
    if (!b.automations?.monthlyReport) return;
    const local = localParts(now, b.timezone);
    if (local.day !== 1 || local.hour < SEND_HOUR) return;

    // The previous calendar month, in the business's time zone.
    const thisMonthStart = local.date; // "YYYY-MM-01"
    const lastMonthStart = `${addDays(thisMonthStart, -1).slice(0, 7)}-01`;
    const monthKey = lastMonthStart.slice(0, 7);
    if (b.lastReportMonth === monthKey) return;

    const fromMs = zonedToUtc(lastMonthStart, "00:00", b.timezone);
    const toMs = zonedToUtc(thisMonthStart, "00:00", b.timezone);
    const fromIso = new Date(fromMs).toISOString();
    const toIso = new Date(toMs).toISOString();
    const inMonth = (iso: string) => iso >= fromIso && iso < toIso;

    const conversations = (await d.store.conversationsUpdated(b.id, fromIso, new Date(now).toISOString()))
      .filter((c) => inMonth(c.createdAt));
    const bookings = (await d.store.bookingsStarting(
      b.id,
      new Date(fromMs - 60 * 86400000).toISOString(),
      new Date(toMs + 120 * 86400000).toISOString(),
    )).filter((x) => inMonth(x.createdAt));

    const monthLabel = MONTHS[Number(monthKey.slice(5, 7)) - 1]!;
    await d.sms.send(b.twilioNumber, b.ownerPhone, buildReport(b, monthLabel, conversations, bookings));
    await d.store.updateOwnerState(b.id, { lastReportMonth: monthKey });
  },
};
