/**
 * Quote follow-ups: one nudge, the day after, to a customer who got a price or times and went quiet.
 * Plain code, no AI. Sent only between 9 AM and 6 PM in the business's time zone.
 */
import type { Job } from "../scheduled.ts";
import type { Business, Conversation } from "../types.ts";
import { localParts } from "../time.ts";

const HOUR = 3600000;
/** Quiet for at least this long... */
const MIN_QUIET_MS = 20 * HOUR;
/** ...but not longer than this (an old lead is left alone). */
const MAX_QUIET_MS = 48 * HOUR;
const FIRST_HOUR = 9;
const LAST_HOUR = 18;

/** The follow-up text, e.g. "Hi Sam, just checking in from Aloha Pool Care. Still want to get your pool cleaning on the calendar? ..." */
export function followUpText(b: Business, c: Conversation): string {
  const service = b.services.find((s) => s.id === c.lead.serviceId);
  const hi = c.lead.name ? `Hi ${c.lead.name},` : "Hi,";
  const job = service ? `your ${service.name.toLowerCase()}` : "your job";
  return `${hi} just checking in from ${b.name}. Still want to get ${job} on the calendar? Reply with a day that works and I'll send open times.`;
}

/** Whether this conversation should get the follow-up now. */
export function needsFollowUp(c: Conversation, now: number): boolean {
  if (c.status !== "open" || c.bookingId || c.followUpSentAt) return false;
  if (!c.lead.serviceId && !c.offeredSlots.length) return false;
  // The customer went quiet: our text was the last one (an owner text means the owner is handling it).
  const last = c.messages.filter((m) => m.role !== "system").at(-1);
  if (last?.role !== "assistant") return false;
  const quiet = now - Date.parse(c.updatedAt);
  return quiet >= MIN_QUIET_MS && quiet <= MAX_QUIET_MS;
}

export const followUpsJob: Job = {
  name: "followUps",
  async run(b, now, d) {
    if (!b.automations?.followUps || b.paused) return;
    const hour = localParts(now, b.timezone).hour;
    if (hour < FIRST_HOUR || hour >= LAST_HOUR) return;

    const from = new Date(now - MAX_QUIET_MS).toISOString();
    const to = new Date(now - MIN_QUIET_MS + 1).toISOString();
    for (const found of await d.store.conversationsUpdated(b.id, from, to)) {
      // Read it again just before sending, in case the customer texted (or opted out) meanwhile.
      const c = await d.store.conversation(b.id, found.customerPhone);
      if (!c || !needsFollowUp(c, now)) continue;
      const at = new Date(now).toISOString();
      const text = followUpText(b, c);
      c.messages.push({ role: "assistant", text, at });
      c.followUpSentAt = at;
      // The old times may be gone by now; the reply gets fresh ones from the engine.
      c.offeredSlots = [];
      // The thread changed, so updatedAt moves on; followUpSentAt is what stops a second nudge.
      c.updatedAt = at;
      // Saved before sending: a failed send is never retried, so a customer is never nudged twice.
      await d.store.saveConversation(b.id, c);
      try {
        await d.sms.send(b.twilioNumber, c.customerPhone, text);
      } catch (e) {
        d.log?.("Follow-up text failed", { businessId: b.id, error: String(e) });
      }
    }
  },
};
