/**
 * Turns what an owner filled in on the sign-up page (site/start.html) into business settings.
 * The page sends this as JSON in the form's "settings" field; scripts/activate.ts adds the Twilio number.
 */
import type { Automations, Business, Hours, Service } from "./types.ts";

export type PackageId = "front-desk" | "growth" | "done-for-you";

export interface Signup {
  version: 1;
  /** A trade id from site/trades.json, or "other". */
  trade: string;
  businessName: string;
  ownerName: string;
  /** As typed, e.g. "(808) 555-0100". */
  ownerPhone: string;
  email?: string;
  timezone: string;
  serviceArea?: string;
  hours: Hours;
  jobMinutes: number;
  services: Service[];
  faq?: string;
  reviewLink?: string;
  package: PackageId;
  /** missed_only: keep your number and forward unanswered calls. ring_owner: a new number that rings you first. */
  callMode: Business["callMode"];
}

/** US numbers as typed → +1XXXXXXXXXX; anything already in +E.164 is kept. Returns "" if it can't tell. */
export function normalizePhone(raw: string): string {
  const t = raw.trim();
  if (/^\+[1-9]\d{7,14}$/.test(t.replace(/[\s().-]/g, ""))) return t.replace(/[\s().-]/g, "");
  const digits = t.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return "";
}

export function slug(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
}

/** Front Desk gets the missed-call desk only; Growth and up get the scheduled automations too. */
export function automationsFor(pkg: PackageId, hasReviewLink: boolean): Automations {
  if (pkg === "front-desk") return {};
  return { reminders: true, reviews: hasReviewLink, followUps: true, monthlyReport: true };
}

/** Business settings from a sign-up. Check the result with settingsProblems() before saving. */
export function businessFromSignup(s: Signup, twilioNumber: string): Business {
  const reviewLink = s.reviewLink?.trim() || undefined;
  const services = s.services.map((sv) => ({ ...sv, name: sv.name.trim(), keywords: sv.keywords?.filter((k) => k.trim()) }));
  return {
    id: slug(s.businessName),
    name: s.businessName.trim(),
    ownerName: s.ownerName.trim().split(/\s+/)[0]!,
    ownerPhone: normalizePhone(s.ownerPhone),
    twilioNumber: normalizePhone(twilioNumber),
    callMode: s.callMode,
    timezone: s.timezone,
    hours: s.hours,
    jobMinutes: s.jobMinutes,
    leadTimeMinutes: 180,
    daysAhead: 7,
    requireAddress: true,
    serviceArea: s.serviceArea?.trim() || undefined,
    faq: s.faq?.trim() || undefined,
    services,
    reviewLink,
    automations: automationsFor(s.package, Boolean(reviewLink)),
    active: true,
  };
}
