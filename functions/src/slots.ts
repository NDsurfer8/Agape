/** Open appointment times, worked out from the owner's hours and existing bookings. */
import type { Business, Slot } from "./types.ts";
import { addDays, localParts, minutesOf, slotLabel, timeOf, weekdayOf, zonedToUtc } from "./time.ts";

export interface Busy {
  start: string;
  end: string;
}

export interface SlotOptions {
  now: number;
  bookings: Busy[];
  jobMinutes?: number;
}

/** Every bookable time in the window, earliest first. */
export function openSlots(business: Business, opts: SlotOptions): Slot[] {
  const job = opts.jobMinutes ?? business.jobMinutes;
  const earliest = opts.now + business.leadTimeMinutes * 60000;
  const busy = opts.bookings.map((b) => [Date.parse(b.start), Date.parse(b.end)] as const);
  const today = localParts(opts.now, business.timezone).date;
  const blocked = new Set(business.blockedDates ?? []);
  const out: Slot[] = [];
  for (let d = 0; d <= business.daysAhead; d++) {
    const date = addDays(today, d);
    if (blocked.has(date)) continue;
    const windows = business.hours[weekdayOf(date)] ?? [];
    for (const [open, close] of windows) {
      for (let m = minutesOf(open); m + job <= minutesOf(close); m += job) {
        const start = zonedToUtc(date, timeOf(m), business.timezone);
        const end = start + job * 60000;
        if (start < earliest) continue;
        if (busy.some(([bs, be]) => start < be && end > bs)) continue;
        out.push({ start: new Date(start).toISOString(), end: new Date(end).toISOString(), label: slotLabel(start, business.timezone) });
      }
    }
  }
  return out;
}

/**
 * A short, varied set of options to text: the soonest time, then spread over
 * the next days, so the customer isn't offered three times on one morning.
 */
export function pickOptions(slots: Slot[], business: Business, count = 3): Slot[] {
  const picked: Slot[] = [];
  const usedDays = new Set<string>();
  for (const s of slots) {
    const day = localParts(Date.parse(s.start), business.timezone).date;
    if (usedDays.has(day)) continue;
    usedDays.add(day);
    picked.push(s);
    if (picked.length === count) return picked;
  }
  for (const s of slots) {
    if (picked.length === count) break;
    if (!picked.includes(s)) picked.push(s);
  }
  return picked.sort((a, b) => a.start.localeCompare(b.start));
}
