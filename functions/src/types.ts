/** Shared types for the AI front desk. */

export type Weekday = "sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat";

/** Opening windows per weekday, as local "HH:MM" pairs, e.g. { mon: [["08:00", "17:00"]] }. */
export type Hours = Partial<Record<Weekday, Array<[string, string]>>>;

export type Pricing =
  /** A fixed range for the whole job. */
  | { type: "flat"; low: number; high: number }
  /** A rate per unit (per sq ft, per room, per window...), with an optional minimum charge. */
  | { type: "per_unit"; unit: string; lowPerUnit: number; highPerUnit: number; minimum?: number; quantityQuestion: string }
  /** No price by text: the owner quotes on site. */
  | { type: "quote" };

export interface Service {
  id: string;
  name: string;
  /** Words customers use for this service, to help matching. */
  keywords?: string[];
  pricing: Pricing;
  /** Overrides the business's default job length for this service. */
  jobMinutes?: number;
}

/**
 * Changed by the owner's text commands (PAUSE, BLOCK...). Stored apart from the settings,
 * so re-running add-business doesn't undo them.
 */
export interface OwnerState {
  /** The assistant doesn't text or book; customer texts are forwarded to the owner. */
  paused?: boolean;
  /** "YYYY-MM-DD" days, in the business's time zone, with no new bookings. */
  blockedDates?: string[];
  /** The customer the owner's next plain text goes to: whoever the latest alert was about. */
  replyTo?: string;
}

export interface Business extends OwnerState {
  id: string;
  name: string;
  /** How the bot refers to the owner, e.g. "Mike". */
  ownerName: string;
  /** E.164, e.g. +18085550100. Gets booking and handoff alerts. */
  ownerPhone: string;
  /** The Twilio number customers call and text, E.164. */
  twilioNumber: string;
  /**
   * ring_owner: customers call the Twilio number; it rings the owner first and texts back if unanswered.
   * missed_only: the owner's own number forwards unanswered calls to the Twilio number, so every call that arrives is a missed one.
   */
  callMode: "ring_owner" | "missed_only";
  timezone: string;
  hours: Hours;
  jobMinutes: number;
  /** Don't offer times sooner than this many minutes from now. */
  leadTimeMinutes: number;
  /** How many days ahead to look for open times. */
  daysAhead: number;
  services: Service[];
  /** Free text the AI can use to answer questions, e.g. service area, what's included. */
  faq?: string;
  /** Plain description of the area served, e.g. "Honolulu and Kailua". */
  serviceArea?: string;
  requireAddress: boolean;
  /** Optional custom first text after a missed call. */
  missedCallText?: string;
  active: boolean;
}

export interface Slot {
  /** ISO 8601 UTC. */
  start: string;
  end: string;
  /** Human label in the business's time zone, e.g. "Thu Dec 12, 2:00 PM". */
  label: string;
}

export interface Lead {
  name?: string;
  serviceId?: string;
  quantity?: number;
  address?: string;
  details?: string;
  photos: string[];
}

export interface Message {
  /** "owner": a text the owner sent the customer by replying to an alert. */
  role: "customer" | "assistant" | "owner" | "system";
  text: string;
  at: string;
  media?: string[];
}

export type ConversationStatus = "open" | "booked" | "handoff" | "opted_out";

export interface Booking {
  id: string;
  businessId: string;
  customerPhone: string;
  start: string;
  end: string;
  label: string;
  serviceId?: string;
  serviceName?: string;
  estimate?: string;
  name?: string;
  address?: string;
  details?: string;
  photos: string[];
  createdAt: string;
}

export interface Conversation {
  customerPhone: string;
  status: ConversationStatus;
  lead: Lead;
  messages: Message[];
  /** Times offered in the last reply, so "the 2nd one" can be matched. */
  offeredSlots: Slot[];
  bookingId?: string;
  createdAt: string;
  updatedAt: string;
  /** When the missed-call text was last sent, to avoid repeats. */
  lastMissedCallTextAt?: string;
}
