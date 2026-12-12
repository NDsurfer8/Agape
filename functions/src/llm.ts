/**
 * The AI's two jobs, behind one interface so tests and the offline demo can swap it out:
 *  1. extract: read the conversation and pull out the job details the customer has given.
 *  2. reply:   word the next text, given exactly what to say and the facts allowed.
 * The AI never decides prices, times or bookings; engine.ts does.
 */
import type { Business, Conversation, Slot } from "./types.ts";

export interface Extraction {
  name: string | null;
  serviceId: string | null;
  quantity: number | null;
  address: string | null;
  details: string | null;
  /** The customer asked for a person, or is upset, or wants something the bot can't do. */
  wantsHuman: boolean;
  /** 1-based number of the offered time the customer chose, or null. */
  chosenSlot: number | null;
  /** A question the customer asked that should be answered in the reply, or null. */
  question: string | null;
}

export type Step =
  | { kind: "ask"; field: "service" | "quantity" | "address" | "name"; quantityQuestion?: string }
  | { kind: "offer"; serviceName: string; estimate: string | null; slots: Slot[] }
  | { kind: "slot_taken"; slots: Slot[] }
  | { kind: "booked"; slot: Slot; serviceName?: string; address?: string }
  | { kind: "handoff" }
  | { kind: "no_slots" };

export interface ReplyInput {
  business: Business;
  conversation: Conversation;
  step: Step;
  /** The plain template text for this step: the meaning the reply must keep. */
  plain: string;
  question: string | null;
}

export interface Llm {
  extract(business: Business, conversation: Conversation): Promise<Extraction>;
  reply(input: ReplyInput): Promise<string>;
}

// ------------------------------------------------------------------ OpenAI

const EXTRACT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["name", "serviceId", "quantity", "address", "details", "wantsHuman", "chosenSlot", "question"],
  properties: {
    name: { type: ["string", "null"] },
    serviceId: { type: ["string", "null"] },
    quantity: { type: ["number", "null"] },
    address: { type: ["string", "null"] },
    details: { type: ["string", "null"] },
    wantsHuman: { type: "boolean" },
    chosenSlot: { type: ["integer", "null"] },
    question: { type: ["string", "null"] },
  },
} as const;

const REPLY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["text"],
  properties: { text: { type: "string" } },
} as const;

function transcript(c: Conversation): string {
  return c.messages
    .filter((m) => m.role !== "system")
    .slice(-16)
    .map((m) => `${m.role === "customer" ? "Customer" : "Business"}: ${m.text}${m.media?.length ? ` [${m.media.length} photo(s)]` : ""}`)
    .join("\n");
}

export class OpenAiLlm implements Llm {
  constructor(private apiKey: string, private model: string, private fetchImpl: typeof fetch = fetch) {}

  private async json<T>(name: string, schema: object, system: string, user: string): Promise<T> {
    const res = await this.fetchImpl("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify({
        model: this.model,
        temperature: 0.2,
        response_format: { type: "json_schema", json_schema: { name, strict: true, schema } },
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) throw new Error(`OpenAI ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const content = data.choices?.[0]?.message?.content;
    if (!content) throw new Error("OpenAI returned no content");
    return JSON.parse(content) as T;
  }

  extract(business: Business, c: Conversation): Promise<Extraction> {
    const services = business.services
      .map((s) => `- id "${s.id}": ${s.name}${s.keywords?.length ? ` (also called: ${s.keywords.join(", ")})` : ""}${s.pricing.type === "per_unit" ? ` — priced per ${s.pricing.unit}` : ""}`)
      .join("\n");
    const offered = c.offeredSlots.length
      ? c.offeredSlots.map((s, i) => `${i + 1}. ${s.label}`).join("\n")
      : "(none offered yet)";
    const system = `You read text messages sent to ${business.name}, a local service business, and extract booking details.
Only extract what the customer actually said. Use null when unknown. Never guess.
Services (serviceId must be one of these ids, or null):
${services}
Times the business offered in its last message:
${offered}
Rules:
- quantity: a number in the service's unit (e.g. "about 800 square feet" -> 800). null if not given.
- chosenSlot: the number of the offered time the customer picked ("the 2nd", "Thursday works", "2pm"). null if unclear or none offered.
- wantsHuman: true if they ask for a person/owner/callback, are upset, or want something outside booking a listed service.
- name: the customer's name. If the business asked for a name and the customer replied with just a name ("Noah", "noah duran"), that is the name.
- question: a direct question they asked (e.g. "do you come to Kailua?"), else null.
- Carry over details given earlier in the conversation too.`;
    return this.json<Extraction>("extraction", EXTRACT_SCHEMA, system, transcript(c));
  }

  async reply(input: ReplyInput): Promise<string> {
    const b = input.business;
    const system = `You write text messages for ${b.name}${b.serviceArea ? ` (serves ${b.serviceArea})` : ""}. The owner is ${b.ownerName}.
Write ONE friendly, natural SMS. Plain words, no jargon, at most 300 characters, at most one emoji.
It must say what the PLAIN VERSION says. Keep every time, date and price exactly as written there.
Never add a price, time, discount or promise that isn't in the plain version.
${input.question ? `Also briefly answer the customer's question if the facts below answer it; if they don't, say ${b.ownerName} will confirm.` : ""}
Facts about the business: ${b.faq ?? "none"}`;
    const user = `Conversation so far:
${transcript(input.conversation)}

${input.question ? `Customer's question: ${input.question}\n` : ""}PLAIN VERSION:
${input.plain}`;
    const out = await this.json<{ text: string }>("sms", REPLY_SCHEMA, system, user);
    return out.text;
  }
}

// ------------------------------------------------------------------ Offline rules (demo + tests)

const WORD_NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, first: 1, second: 2, third: 3, "1st": 1, "2nd": 2, "3rd": 3 };

const NOT_NAME_REPLIES = new Set(["yes", "yeah", "yep", "no", "nope", "ok", "okay", "sure", "thanks", "thank", "hi", "hello", "hey", "why", "what", "stop", "help"]);

/**
 * A bare reply to the business asking for a name ("Noah", "noah duran"): up to 3 words of letters.
 * Returns the first name, capitalized, or null.
 */
function answeredName(c: Conversation, notNames: Set<string>): string | null {
  for (let i = c.messages.length - 1; i > 0; i--) {
    const m = c.messages[i]!;
    const prev = c.messages.slice(0, i).reverse().find((x) => x.role !== "system");
    if (m.role !== "customer" || prev?.role !== "assistant" || !/\bname\b/i.test(prev.text)) continue;
    const t = m.text.trim().replace(/[.!]+$/, "");
    if (!/^[A-Za-z][A-Za-z'-]*(?:\s+[A-Za-z][A-Za-z'-]*){0,2}$/.test(t)) continue;
    const first = t.split(/\s+/)[0]!;
    const cap = first[0]!.toUpperCase() + first.slice(1).toLowerCase();
    if (NOT_NAME_REPLIES.has(first.toLowerCase()) || notNames.has(cap)) continue;
    return cap;
  }
  return null;
}

/** A simple rule-based stand-in for the AI, so the demo runs with no API key. */
export class RuleLlm implements Llm {
  async extract(business: Business, c: Conversation): Promise<Extraction> {
    const customer = c.messages.filter((m) => m.role === "customer");
    const all = customer.map((m) => m.text).join(" \n ").toLowerCase();
    const last = (customer.at(-1)?.text ?? "").toLowerCase();

    let serviceId: string | null = null;
    for (const s of business.services) {
      const words = [s.name, ...(s.keywords ?? [])].map((w) => w.toLowerCase());
      if (words.some((w) => all.includes(w))) serviceId = s.id;
    }
    const qty = all.match(/(\d[\d,]*)\s*(sq\.?\s*ft|square\s*feet|sqft|ft|rooms?|windows?|items?|hours?)/);
    const addr = all.match(/\b(\d{1,6}\s+[a-z0-9.' ]+?\s(?:st|street|ave|avenue|rd|road|dr|drive|ln|lane|pl|place|way|blvd|ct|court|loop|pkwy|hwy)\b\.?)/);
    const NOT_NAMES = new Set(["At", "In", "On", "The", "A", "An", "Here", "Not", "Just", "So", "Very", "Really", "Looking", "Interested", "Calling"]);
    const phrased = [...customer]
      .reverse()
      .map((m) => m.text.match(/(?:\b[Ii]'m|\b[Ii] am|\b[Tt]his is|\b[Mm]y name is|\b[Nn]ame's|\b[Ii]t's)\s+([A-Z][a-z]+)/))
      .find((m) => m && !NOT_NAMES.has(m[1]!));
    const name = phrased ? phrased[1]! : answeredName(c, NOT_NAMES);

    let chosenSlot: number | null = null;
    if (c.offeredSlots.length) {
      const n = last.match(/\b([1-3])\b|\b(one|two|three|first|second|third|1st|2nd|3rd)\b/);
      if (n) chosenSlot = n[1] ? Number(n[1]) : WORD_NUMBERS[n[2]!] ?? null;
      if (!chosenSlot) {
        const i = c.offeredSlots.findIndex((s) => last.includes(s.label.slice(0, 3).toLowerCase()));
        if (i >= 0) chosenSlot = i + 1;
      }
      if (chosenSlot && chosenSlot > c.offeredSlots.length) chosenSlot = null;
    }

    return {
      name,
      serviceId,
      quantity: qty ? Number(qty[1]!.replace(/,/g, "")) : null,
      address: addr ? addr[1]!.replace(/\b\w/g, (ch) => ch.toUpperCase()) : null,
      details: null,
      wantsHuman: /\b(human|person|real person|owner|call me|speak to|talk to)\b/.test(last),
      chosenSlot,
      question: last.includes("?") ? last : null,
    };
  }

  async reply(input: ReplyInput): Promise<string> {
    return input.plain;
  }
}
