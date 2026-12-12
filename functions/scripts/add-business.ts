/**
 * Add or update a business in Firestore from a JSON file.
 *
 *   gcloud auth application-default login      (once, so this script can reach your project)
 *   GOOGLE_CLOUD_PROJECT=your-project npm run add-business -- ../examples/pool-business.json
 *
 * Checks the file first and refuses anything that would break the conversation.
 */
import { readFileSync } from "node:fs";
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { FirestoreStore } from "../src/store.ts";
import type { Business } from "../src/types.ts";
import { minutesOf } from "../src/time.ts";

const file = process.argv[2];
if (!file) {
  console.error("Usage: npm run add-business -- path/to/business.json");
  process.exit(1);
}
const b = JSON.parse(readFileSync(file, "utf8")) as Business;

const problems: string[] = [];
const e164 = /^\+[1-9]\d{7,14}$/;
if (!b.id || !/^[a-z0-9-]+$/.test(b.id)) problems.push("id: lowercase letters, numbers and dashes only");
if (!e164.test(b.ownerPhone ?? "")) problems.push("ownerPhone: use +1XXXXXXXXXX format");
if (!e164.test(b.twilioNumber ?? "")) problems.push("twilioNumber: use +1XXXXXXXXXX format");
if (b.ownerPhone === b.twilioNumber) problems.push("ownerPhone and twilioNumber must differ");
try {
  new Intl.DateTimeFormat("en-US", { timeZone: b.timezone });
} catch {
  problems.push(`timezone: "${b.timezone}" isn't a valid zone, e.g. America/Los_Angeles`);
}
if (!(b.jobMinutes >= 15)) problems.push("jobMinutes: at least 15");
if (!b.services?.length) problems.push("services: add at least one");
const ids = new Set<string>();
for (const s of b.services ?? []) {
  if (ids.has(s.id)) problems.push(`services: duplicate id ${s.id}`);
  ids.add(s.id);
  if (s.pricing.type === "flat" && !(s.pricing.low > 0 && s.pricing.high >= s.pricing.low)) problems.push(`${s.id}: flat price needs low > 0 and high >= low`);
  if (s.pricing.type === "per_unit" && !s.pricing.quantityQuestion) problems.push(`${s.id}: per_unit needs a quantityQuestion`);
}
for (const [day, windows] of Object.entries(b.hours ?? {})) {
  for (const [open, close] of windows ?? []) {
    if (!/^\d\d:\d\d$/.test(open) || !/^\d\d:\d\d$/.test(close) || minutesOf(close) <= minutesOf(open)) problems.push(`hours.${day}: "${open}"–"${close}" isn't a valid window`);
  }
}
if (problems.length) {
  console.error("Not saved. Please fix:\n- " + problems.join("\n- "));
  process.exit(1);
}

initializeApp();
await new FirestoreStore(getFirestore()).saveBusiness(b);
console.log(`Saved ${b.name}. Calls and texts to ${b.twilioNumber} now reach the front desk.`);
