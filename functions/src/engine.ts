/**
 * The conversation engine. Code decides what happens; the AI only reads and words.
 *
 *   customer text -> AI extracts details -> code picks the next step
 *   (ask for a detail / offer times / book / hand to the owner) -> AI words it -> checked -> sent
 */
import type { Llm, Step } from "./llm.ts";
import type { Booking, Business, Conversation, Lead, Slot } from "./types.ts";
import { estimate, needsQuantity } from "./pricing.ts";
import { openSlots, pickOptions, type Busy } from "./slots.ts";
import { localParts } from "./time.ts";

export interface EngineDeps {
  llm: Llm;
  now: () => number;
  /** Bookings already taken, for working out open times. */
  busy: () => Promise<Busy[]>;
  /** Saves the booking unless the time was taken meanwhile. Returns false on a clash. */
  book: (booking: Booking) => Promise<boolean>;
  newId: () => string;
}

export interface InboundResult {
  /** Text to send back to the customer, if any. */
  reply: string | null;
  conversation: Conversation;
  booking?: Booking;
  /** Texts to send to the owner. */
  ownerAlerts: string[];
}

const MAX_CUSTOMER_MESSAGES = 25;
const MAX_SMS = 480;

const STOP_WORDS = new Set(["stop", "stopall", "unsubscribe", "cancel", "end", "quit", "optout", "revoke"]);
const START_WORDS = new Set(["start", "unstop", "yes", "optin"]);
const HELP_WORDS = new Set(["help", "info"]);

export function newConversation(customerPhone: string, now: number): Conversation {
  const at = new Date(now).toISOString();
  return { customerPhone, status: "open", lead: { photos: [] }, messages: [], offeredSlots: [], createdAt: at, updatedAt: at };
}

export function missedCallText(b: Business): string {
  return (
    b.missedCallText ??
    `Hi, this is ${b.name}! Sorry we missed your call. What can we help you with? Reply here and we'll get you booked. (Reply STOP to opt out)`
  );
}

// ------------------------------------------------------------------ plain templates (also the fallback when the AI fails)

function list(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`;
}

export function plainText(step: Step, b: Business): string {
  switch (step.kind) {
    case "ask":
      if (step.field === "service") return `Happy to help! What do you need? We do ${list(b.services.map((s) => s.name.toLowerCase()))}.`;
      if (step.field === "quantity") return step.quantityQuestion ?? "About how big is the job?";
      if (step.field === "address") return "What's the address for the job?";
      return "And what name should I put this under?";
    case "offer": {
      const price = step.estimate ? `${step.serviceName} usually runs ${step.estimate}. ` : `${b.ownerName} will confirm the price on site. `;
      const times = step.slots.map((s, i) => `${i + 1}) ${s.label}`).join("  ");
      return `${price}I can book you for: ${times}. Which works? Just reply 1, 2 or 3.`;
    }
    case "slot_taken": {
      const times = step.slots.map((s, i) => `${i + 1}) ${s.label}`).join("  ");
      return `Sorry, that time was just taken. I can do: ${times}. Which works?`;
    }
    case "booked":
      return `You're booked for ${step.slot.label}${step.address ? ` at ${step.address}` : ""}. ${b.ownerName} will see you then! Text here if anything changes.`;
    case "handoff":
      return `No problem, I've let ${b.ownerName} know. They'll text or call you back shortly.`;
    case "no_slots":
      return `We're fully booked for the next few days, but I've passed your details to ${b.ownerName}, who'll reach out to find a time.`;
  }
}

/**
 * The AI's wording is used only if it keeps every offered time and adds no price
 * that isn't in the plain version. Otherwise the plain version is sent.
 */
export function checkedReply(aiText: string | null | undefined, plain: string, step: Step): string {
  const text = (aiText ?? "").trim();
  if (!text || text.length > MAX_SMS) return plain;
  const prices = text.match(/\$\s?\d[\d,]*(?:\.\d+)?/g) ?? [];
  for (const p of prices) if (!plain.includes(p.replace(/\s/g, ""))) return plain;
  const mustKeep =
    step.kind === "offer" || step.kind === "slot_taken" ? step.slots.map((s) => s.label) : step.kind === "booked" ? [step.slot.label] : [];
  for (const label of mustKeep) if (!text.includes(label)) return plain;
  return text;
}

// ------------------------------------------------------------------ main entry

function mergeLead(lead: Lead, x: { name: string | null; serviceId: string | null; quantity: number | null; address: string | null; details: string | null }, b: Business): Lead {
  const next = { ...lead, photos: [...lead.photos] };
  if (x.name?.trim()) next.name = x.name.trim().slice(0, 60);
  if (x.serviceId && b.services.some((s) => s.id === x.serviceId)) next.serviceId = x.serviceId;
  if (x.quantity !== null && Number.isFinite(x.quantity) && x.quantity > 0 && x.quantity < 1e6) next.quantity = x.quantity;
  if (x.address?.trim()) next.address = x.address.trim().slice(0, 160);
  if (x.details?.trim()) next.details = x.details.trim().slice(0, 300);
  return next;
}

function ownerSummary(b: Business, booking: Booking): string {
  const parts = [
    `New booking: ${booking.serviceName ?? "Job"}`,
    booking.label,
    booking.name,
    booking.address,
    booking.estimate ? `est ${booking.estimate}` : undefined,
    booking.customerPhone,
  ].filter(Boolean);
  const photos = booking.photos.length ? `\nPhotos: ${booking.photos.join(" ")}` : "";
  const details = booking.details ? `\nNotes: ${booking.details}` : "";
  return `${parts.join(" · ")}${details}${photos}`;
}

export async function handleInbound(
  business: Business,
  existing: Conversation | null,
  customerPhone: string,
  text: string,
  media: string[],
  deps: EngineDeps,
): Promise<InboundResult> {
  const now = deps.now();
  const at = new Date(now).toISOString();
  let convo: Conversation = existing
    ? { ...existing, lead: { ...existing.lead, photos: [...existing.lead.photos] }, messages: [...existing.messages] }
    : newConversation(customerPhone, now);
  convo.updatedAt = at;
  const body = text.trim();
  const word = body.toLowerCase().replace(/[^a-z]/g, "");
  const alerts: string[] = [];
  const who = convo.lead.name ? `${convo.lead.name} (${customerPhone})` : customerPhone;

  // Carrier keywords. Twilio sends the official STOP/START/HELP replies itself; we only record the choice.
  if (STOP_WORDS.has(word)) {
    convo.status = "opted_out";
    convo.messages.push({ role: "customer", text: body, at });
    return { reply: null, conversation: convo, ownerAlerts: [] };
  }
  if (START_WORDS.has(word) && convo.status === "opted_out") {
    convo.status = "open";
    convo.messages.push({ role: "customer", text: body, at });
    return { reply: null, conversation: convo, ownerAlerts: [] };
  }
  if (HELP_WORDS.has(word)) {
    convo.messages.push({ role: "customer", text: body, at });
    return { reply: null, conversation: convo, ownerAlerts: [] };
  }
  if (convo.status === "opted_out") return { reply: null, conversation: convo, ownerAlerts: [] };

  convo.messages.push({ role: "customer", text: body, at, ...(media.length ? { media } : {}) });
  if (media.length) convo.lead.photos.push(...media.slice(0, 5));

  // The owner texted PAUSE: no replies or bookings, just pass the message on.
  if (business.paused) {
    alerts.push(`Message from ${who} (assistant paused): "${body.slice(0, 300)}"${media.length ? ` + ${media.length} photo(s)` : ""}`);
    return { reply: null, conversation: convo, ownerAlerts: alerts };
  }

  const say = (reply: string): InboundResult => {
    convo.messages.push({ role: "assistant", text: reply, at });
    return { reply, conversation: convo, ownerAlerts: alerts };
  };

  // Already booked or with the owner: pass it on, acknowledge once.
  if (convo.status === "booked" || convo.status === "handoff") {
    alerts.push(`Message from ${who}: "${body.slice(0, 300)}"${media.length ? ` + ${media.length} photo(s)` : ""}`);
    const last = convo.messages.filter((m) => m.role === "assistant").at(-1)?.text ?? "";
    const ack = `Thanks! I've passed this to ${business.ownerName}.`;
    if (last === ack) return { reply: null, conversation: convo, ownerAlerts: alerts };
    return say(ack);
  }

  const handoff = async (reason: string): Promise<InboundResult> => {
    convo.status = "handoff";
    alerts.push(`${reason}: ${who}${convo.lead.address ? ` · ${convo.lead.address}` : ""}. Last message: "${body.slice(0, 200)}"`);
    return reply({ kind: "handoff" }, null);
  };

  const reply = async (step: Step, question: string | null): Promise<InboundResult> => {
    const plain = plainText(step, business);
    let ai: string | null = null;
    try {
      ai = await deps.llm.reply({ business, conversation: convo, step, plain, question });
    } catch {
      ai = null;
    }
    return say(checkedReply(ai, plain, step));
  };

  if (convo.messages.filter((m) => m.role === "customer").length > MAX_CUSTOMER_MESSAGES) {
    return handoff("Long conversation, please take over");
  }

  let x;
  try {
    x = await deps.llm.extract(business, convo);
  } catch {
    return handoff("The assistant couldn't read a message, please reply");
  }
  convo.lead = mergeLead(convo.lead, x, business);

  if (x.wantsHuman) return handoff("Customer asked for you");

  const service = business.services.find((s) => s.id === convo.lead.serviceId);
  const jobMinutes = service?.jobMinutes ?? business.jobMinutes;

  // A pick from the times we offered.
  if (x.chosenSlot && convo.offeredSlots.length) {
    const slot = convo.offeredSlots[x.chosenSlot - 1];
    if (slot) {
      const est = service ? estimate(service, convo.lead.quantity) : null;
      const booking: Booking = {
        id: deps.newId(),
        businessId: business.id,
        customerPhone,
        start: slot.start,
        end: slot.end,
        label: slot.label,
        photos: [...convo.lead.photos],
        createdAt: at,
        ...(service ? { serviceId: service.id, serviceName: service.name } : {}),
        ...(est ? { estimate: est.text } : {}),
        ...(convo.lead.name ? { name: convo.lead.name } : {}),
        ...(convo.lead.address ? { address: convo.lead.address } : {}),
        ...(convo.lead.details ? { details: convo.lead.details } : {}),
      };
      // The owner may have blocked the day since these times were offered.
      const dayBlocked = business.blockedDates?.includes(localParts(Date.parse(slot.start), business.timezone).date) ?? false;
      const stillFree = !dayBlocked && Date.parse(slot.start) > now && (await deps.book(booking));
      if (stillFree) {
        convo.status = "booked";
        convo.bookingId = booking.id;
        convo.offeredSlots = [];
        alerts.push(ownerSummary(business, booking));
        const result = await reply(
          { kind: "booked", slot, ...(service ? { serviceName: service.name } : {}), ...(convo.lead.address ? { address: convo.lead.address } : {}) },
          null,
        );
        return { ...result, booking };
      }
      const fresh = pickOptions(openSlots(business, { now, bookings: await deps.busy(), jobMinutes }), business);
      if (!fresh.length) {
        convo.status = "handoff";
        alerts.push(`No open times left for ${who}. Please arrange a time.`);
        return reply({ kind: "no_slots" }, null);
      }
      convo.offeredSlots = fresh;
      return reply({ kind: "slot_taken", slots: fresh }, null);
    }
  }

  // Still missing a detail: ask for the next one.
  if (!service) return reply({ kind: "ask", field: "service" }, x.question);
  if (needsQuantity(service) && convo.lead.quantity === undefined && service.pricing.type === "per_unit") {
    return reply({ kind: "ask", field: "quantity", quantityQuestion: service.pricing.quantityQuestion }, x.question);
  }
  if (business.requireAddress && !convo.lead.address) return reply({ kind: "ask", field: "address" }, x.question);
  if (!convo.lead.name) return reply({ kind: "ask", field: "name" }, x.question);

  // Everything needed: offer real open times with the owner's price.
  const slots = pickOptions(openSlots(business, { now, bookings: await deps.busy(), jobMinutes }), business);
  if (!slots.length) {
    convo.status = "handoff";
    alerts.push(`No open times for ${who} (${service.name}). Please arrange a time.`);
    return reply({ kind: "no_slots" }, x.question);
  }
  convo.offeredSlots = slots;
  const est = estimate(service, convo.lead.quantity);
  return reply({ kind: "offer", serviceName: service.name, estimate: est?.text ?? null, slots }, x.question);
}
