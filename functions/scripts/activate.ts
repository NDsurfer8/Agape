/**
 * Turn a sign-up from the website into a business settings file.
 *
 *   1. In Netlify (Forms → setup), open the submission and copy the "settings" field into a file, e.g. signup.json.
 *   2. Buy a Twilio number for them, then:
 *        npm run activate -- signup.json +18085550199
 *   3. Read the file it writes (businesses/<id>.json), fix anything, then save it:
 *        npm run add-business -- ../businesses/<id>.json
 *
 * Nothing is saved to Firebase by this script, and no account is needed to run it.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { businessFromSignup, type Signup } from "../src/signup.ts";
import { settingsProblems } from "../src/validate.ts";

const [file, twilioNumber] = process.argv.slice(2);
if (!file || !twilioNumber) {
  console.error("Usage: npm run activate -- signup.json +1XXXXXXXXXX");
  process.exit(1);
}
const signup = JSON.parse(readFileSync(file, "utf8")) as Signup;
const b = businessFromSignup(signup, twilioNumber);
const out = new URL(`../../businesses/${b.id}.json`, import.meta.url);
mkdirSync(new URL("../../businesses/", import.meta.url), { recursive: true });
writeFileSync(out, JSON.stringify(b, null, 2) + "\n");

const problems = settingsProblems(b);
console.log(`Wrote businesses/${b.id}.json for ${b.name} (${signup.package}, ${b.services.length} services).`);
if (problems.length) {
  console.log("Fix these before saving:\n- " + problems.join("\n- "));
  process.exit(1);
}
console.log(`Looks good. Save it with: npm run add-business -- ../businesses/${b.id}.json`);
if (b.callMode === "missed_only") console.log(`Then have the owner forward unanswered calls to ${b.twilioNumber} (their carrier's "forward when busy/no answer").`);
