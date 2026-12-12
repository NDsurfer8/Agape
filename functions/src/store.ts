/**
 * Storage. Firestore layout:
 *   businesses/{businessId}                          the business's settings
 *   numbers/{twilioNumber}                           { businessId } lookup for incoming calls and texts
 *   businesses/{id}/conversations/{customerPhone}    one thread per customer
 *   businesses/{id}/bookings/{startIso}              keyed by start time, so a time can only be booked once
 *   businesses/{id}/owner/state                      set by the owner's text commands (PAUSE, BLOCK...)
 */
import type { Booking, Business, Conversation, OwnerState } from "./types.ts";
import type { Busy } from "./slots.ts";

export interface Store {
  businessByNumber(twilioNumber: string): Promise<Business | null>;
  conversation(businessId: string, customerPhone: string): Promise<Conversation | null>;
  saveConversation(businessId: string, c: Conversation): Promise<void>;
  busy(businessId: string, fromIso: string): Promise<Busy[]>;
  /** Saves the booking unless its start time is already taken. */
  book(booking: Booking): Promise<boolean>;
  /** Saves the settings only; the owner's state is left as it is. */
  saveBusiness(b: Business): Promise<void>;
  /** Changes only the fields given. */
  updateOwnerState(businessId: string, patch: OwnerState): Promise<void>;
}

const ownerKeys = ["paused", "blockedDates", "replyTo"] as const satisfies ReadonlyArray<keyof OwnerState>;

function settingsOnly(b: Business): Business {
  const out = { ...b };
  for (const k of ownerKeys) delete out[k];
  return out;
}

export class MemoryStore implements Store {
  businesses = new Map<string, Business>();
  conversations = new Map<string, Conversation>();
  bookings = new Map<string, Booking>();
  ownerStates = new Map<string, OwnerState>();
  async businessByNumber(n: string) {
    const b = [...this.businesses.values()].find((x) => x.twilioNumber === n);
    return b ? { ...b, ...this.ownerStates.get(b.id) } : null;
  }
  async conversation(bid: string, phone: string) {
    return structuredClone(this.conversations.get(`${bid}/${phone}`) ?? null);
  }
  async saveConversation(bid: string, c: Conversation) {
    this.conversations.set(`${bid}/${c.customerPhone}`, structuredClone(c));
  }
  async busy(bid: string, fromIso: string) {
    return [...this.bookings.values()].filter((b) => b.businessId === bid && b.end > fromIso).map((b) => ({ start: b.start, end: b.end }));
  }
  async book(b: Booking) {
    const key = `${b.businessId}/${b.start}`;
    const clash = [...this.bookings.values()].some((x) => x.businessId === b.businessId && x.start < b.end && x.end > b.start);
    if (this.bookings.has(key) || clash) return false;
    this.bookings.set(key, b);
    return true;
  }
  async saveBusiness(b: Business) {
    this.businesses.set(b.id, settingsOnly(b));
  }
  async updateOwnerState(bid: string, patch: OwnerState) {
    this.ownerStates.set(bid, { ...this.ownerStates.get(bid), ...patch });
  }
}

/** Firestore implementation. Pass in admin.firestore() so this file has no hard dependency for tests. */
export class FirestoreStore implements Store {
  constructor(private db: import("firebase-admin/firestore").Firestore) {}

  async businessByNumber(n: string): Promise<Business | null> {
    const link = await this.db.collection("numbers").doc(n).get();
    const id = link.get("businessId") as string | undefined;
    if (!id) return null;
    const ref = this.db.collection("businesses").doc(id);
    const [snap, state] = await Promise.all([ref.get(), ref.collection("owner").doc("state").get()]);
    if (!snap.exists) return null;
    return { ...(snap.data() as Business), ...((state.data() as OwnerState | undefined) ?? {}) };
  }

  async conversation(bid: string, phone: string): Promise<Conversation | null> {
    const snap = await this.db.collection("businesses").doc(bid).collection("conversations").doc(phone).get();
    return snap.exists ? (snap.data() as Conversation) : null;
  }

  async saveConversation(bid: string, c: Conversation): Promise<void> {
    // Keep the stored thread bounded.
    const trimmed = { ...c, messages: c.messages.slice(-60) };
    await this.db.collection("businesses").doc(bid).collection("conversations").doc(c.customerPhone).set(trimmed);
  }

  async busy(bid: string, fromIso: string) {
    const snap = await this.db.collection("businesses").doc(bid).collection("bookings").where("end", ">", fromIso).get();
    return snap.docs.map((d) => ({ start: d.get("start") as string, end: d.get("end") as string }));
  }

  async book(b: Booking): Promise<boolean> {
    const ref = this.db.collection("businesses").doc(b.businessId).collection("bookings").doc(b.start);
    return this.db.runTransaction(async (tx) => {
      const existing = await tx.get(ref);
      if (existing.exists) return false;
      tx.create(ref, b);
      return true;
    });
  }

  async saveBusiness(b: Business): Promise<void> {
    const batch = this.db.batch();
    batch.set(this.db.collection("businesses").doc(b.id), settingsOnly(b));
    batch.set(this.db.collection("numbers").doc(b.twilioNumber), { businessId: b.id });
    await batch.commit();
  }

  async updateOwnerState(bid: string, patch: OwnerState): Promise<void> {
    await this.db.collection("businesses").doc(bid).collection("owner").doc("state").set(patch, { merge: true });
  }
}
