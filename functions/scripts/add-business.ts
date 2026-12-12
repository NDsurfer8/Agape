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
import { settingsProblems } from "../src/validate.ts";

const file = process.argv[2];
if (!file) {
  console.error("Usage: npm run add-business -- path/to/business.json");
  process.exit(1);
}
const b = JSON.parse(readFileSync(file, "utf8")) as Business;

const problems = settingsProblems(b);
if (problems.length) {
  console.error("Not saved. Please fix:\n- " + problems.join("\n- "));
  process.exit(1);
}

initializeApp();
await new FirestoreStore(getFirestore()).saveBusiness(b);
console.log(`Saved ${b.name}. Calls and texts to ${b.twilioNumber} now reach the front desk.`);
