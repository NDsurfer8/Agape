import { readFileSync } from "node:fs";
import type { Business, Booking } from "../src/types.ts";
import type { Extraction, Llm, ReplyInput } from "../src/llm.ts";
import type { EngineDeps } from "../src/engine.ts";
import type { HandlerDeps } from "../src/handlers.ts";
import { RuleLlm } from "../src/llm.ts";
import { MemoryStore } from "../src/store.ts";

export function poolBusiness(overrides: Partial<Business> = {}): Business {
  const b = JSON.parse(readFileSync(new URL("../../examples/pool-business.json", import.meta.url), "utf8")) as Business;
  return { ...b, ...overrides };
}

export const blank: Extraction = {
  name: null, serviceId: null, quantity: null, address: null, details: null, wantsHuman: false, chosenSlot: null, question: null,
};

/** An AI stand-in that returns scripted extractions in order and echoes or overrides replies. */
export class ScriptedLlm implements Llm {
  replies: ReplyInput[] = [];
  constructor(private extractions: Array<Partial<Extraction> | Error>, private replyText?: (i: ReplyInput) => string | Error) {}
  async extract(): Promise<Extraction> {
    const next = this.extractions.shift();
    if (next instanceof Error) throw next;
    return { ...blank, ...(next ?? {}) };
  }
  async reply(i: ReplyInput): Promise<string> {
    this.replies.push(i);
    const r = this.replyText?.(i);
    if (r instanceof Error) throw r;
    return r ?? i.plain;
  }
}

/** Tuesday 15 Dec 2026, 07:00 in Honolulu (17:00 UTC). */
export const TUESDAY_7AM_HNL = Date.parse("2026-12-15T17:00:00Z");

/** Webhook deps over an in-memory store, with every text sent recorded in `sent`. */
export function handlerSetup(overrides: Partial<Business> = {}) {
  const store = new MemoryStore();
  const b = poolBusiness(overrides);
  store.businesses.set(b.id, b);
  const sent: Array<{ from: string; to: string; body: string }> = [];
  let now = TUESDAY_7AM_HNL;
  const d: HandlerDeps = {
    store,
    sms: { send: async (from, to, body) => void sent.push({ from, to, body }) },
    llm: new RuleLlm(),
    now: () => now,
    baseUrl: "https://example.test",
  };
  return { store, b, sent, d, advance: (ms: number) => (now += ms) };
}

export function memoryDeps(llm: Llm, now = TUESDAY_7AM_HNL) {
  const bookings: Booking[] = [];
  let n = 0;
  const deps: EngineDeps = {
    llm,
    now: () => now,
    busy: async () => bookings.map((b) => ({ start: b.start, end: b.end })),
    book: async (b) => {
      if (bookings.some((x) => x.start < b.end && x.end > b.start)) return false;
      bookings.push(b);
      return true;
    },
    newId: () => `bk${++n}`,
  };
  return { deps, bookings };
}
