/**
 * Automation: review requests. A few hours after a job ends, the customer gets one text with the
 * business's review link. Plain code only, no AI.
 *
 * - Sent for bookings that ended 2 to 26 hours ago, only between 9 AM and 7 PM local time.
 *   A job ending in the evening gets its request the next morning, at most ~16 hours later,
 *   so 26 hours leaves room for a missed run or two.
 * - At most one request per customer phone every 90 days. A booking skipped for this reason is
 *   left unmarked: it simply drops out of the 26-hour window, and the marks stay truthful
 *   (reviewRequestSentAt always means a text went out).
 */
import { newConversation } from "../engine.ts";
import type { Job } from "../scheduled.ts";
import type { Booking, Business } from "../types.ts";
import { localParts } from "../time.ts";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** Bookings that ended in [now - MAX_AFTER, now - MIN_AFTER] are due. */
const MIN_AFTER = 2 * HOUR;
const MAX_AFTER = 26 * HOUR;
/** Local hours when texts may go out: 9:00 up to 19:00. */
const SEND_FROM_HOUR = 9;
const SEND_UNTIL_HOUR = 19;
const ONCE_PER = 90 * DAY;
/** How far back to look for earlier requests to the same phone. */
const LOOK_BACK = 100 * DAY;

export function reviewRequestText(b: Business, name?: string): string {
  const hi = name ? `Hi ${name.split(/\s+/)[0]},` : "Hi,";
  return `${hi} thanks for choosing ${b.name}! If you were happy with the job, a quick review would mean a lot: ${b.reviewLink}`;
}

/** The longest job this business books, in ms, to know how far back a due job may have started. */
function longestJob(b: Business): number {
  const minutes = Math.max(b.jobMinutes, ...b.services.map((s) => s.jobMinutes ?? 0));
  return minutes * 60_000;
}

export const reviewsJob: Job = {
  name: "reviews",
  async run(b, now, d) {
    if (!b.automations?.reviews || !b.reviewLink || b.paused) return;
    const hour = localParts(now, b.timezone).hour;
    if (hour < SEND_FROM_HOUR || hour >= SEND_UNTIL_HOUR) return;

    const iso = (ms: number) => new Date(ms).toISOString();
    const endFrom = iso(now - MAX_AFTER);
    const endTo = iso(now - MIN_AFTER);
    // Bookings are found by start time; widen by the longest job plus a day of slack.
    const candidates = await d.store.bookingsStarting(b.id, iso(now - MAX_AFTER - longestJob(b) - DAY), endTo);
    const due = candidates.filter(
      (k) => k.end >= endFrom && k.end <= endTo && !k.reviewRequestSentAt && k.status !== "cancelled" && k.status !== "reschedule_requested",
    );
    if (due.length === 0) return;

    // When each phone was last asked for a review.
    const lastAsked = new Map<string, number>();
    const noteAsked = (k: Booking) => {
      if (!k.reviewRequestSentAt) return;
      const t = Date.parse(k.reviewRequestSentAt);
      if (t > (lastAsked.get(k.customerPhone) ?? 0)) lastAsked.set(k.customerPhone, t);
    };
    for (const k of await d.store.bookingsStarting(b.id, iso(now - LOOK_BACK), iso(now + DAY))) noteAsked(k);

    for (const k of due) {
      const last = lastAsked.get(k.customerPhone);
      if (last !== undefined && now - last < ONCE_PER) continue;

      const convo = (await d.store.conversation(b.id, k.customerPhone)) ?? newConversation(k.customerPhone, now);
      if (convo.status === "opted_out") continue;

      const text = reviewRequestText(b, k.name ?? convo.lead.name);
      const at = iso(now);
      // Mark first: a failed save must not lead to a second text on the next run.
      await d.store.updateBooking(b.id, k.start, { reviewRequestSentAt: at });
      await d.sms.send(b.twilioNumber, k.customerPhone, text);
      convo.messages.push({ role: "assistant", text, at });
      convo.updatedAt = at;
      await d.store.saveConversation(b.id, convo);
      lastAsked.set(k.customerPhone, now);
    }
  },
};
