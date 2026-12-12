/**
 * Try the front desk in your terminal, no Twilio needed.
 *
 *   npm run simulate                         offline rules, no API key
 *   OPENAI_API_KEY=sk-... npm run simulate   the real AI
 *   npm run simulate -- --business ../examples/pool-business.json
 *   npm run simulate -- --script "pool is green" "12 Main St" "I'm Maria" "2"
 *
 * Commands while chatting:  /call  (a missed call)   /photo  (attach a photo)   /reset   /quit
 *                           /owner <text>  (text as the owner: PAUSE, RESUME, BLOCK Fri, STATUS, or a reply to the customer)
 */
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { onSms, onVoiceStatus, type HandlerDeps } from "../src/handlers.ts";
import { OpenAiLlm, RuleLlm } from "../src/llm.ts";
import { MemoryStore } from "../src/store.ts";
import type { Business } from "../src/types.ts";

const args = process.argv.slice(2);
const bizPath = args.includes("--business") ? args[args.indexOf("--business") + 1]! : new URL("../../examples/pool-business.json", import.meta.url);
const scriptAt = args.indexOf("--script");
const script = scriptAt >= 0 ? args.slice(scriptAt + 1) : null;

const business = JSON.parse(readFileSync(bizPath, "utf8")) as Business;
const CUSTOMER = "+15555550123";
const useAi = Boolean(process.env.OPENAI_API_KEY);

const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const green = (s: string) => `\x1b[32m${s}\x1b[0m`;
const yellow = (s: string) => `\x1b[33m${s}\x1b[0m`;
const unxml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

function fresh(): { d: HandlerDeps; store: MemoryStore } {
  const store = new MemoryStore();
  store.businesses.set(business.id, business);
  const d: HandlerDeps = {
    store,
    llm: useAi ? new OpenAiLlm(process.env.OPENAI_API_KEY!, process.env.OPENAI_MODEL ?? "gpt-4o-mini") : new RuleLlm(),
    now: () => Date.now(),
    baseUrl: "https://example.test",
    sms: {
      send: async (_from, to, body) => {
        if (to === business.ownerPhone) console.log(yellow(`\n  📲 Text to ${business.ownerName} (owner):\n  ${body.replace(/\n/g, "\n  ")}\n`));
        else console.log(green(`  ${business.name}: ${body}`));
      },
    },
  };
  return { d, store };
}

let { d } = fresh();
let photoCount = 0;

async function say(line: string): Promise<boolean> {
  const t = line.trim();
  if (!t) return true;
  if (t === "/quit") return false;
  if (t === "/reset") {
    ({ d } = fresh());
    console.log(dim("  (new customer, nothing booked)"));
    return true;
  }
  if (t === "/call") {
    console.log(dim(`  📞 You call ${business.name}… ${business.ownerName} doesn't pick up.`));
    await onVoiceStatus({ To: business.twilioNumber, From: CUSTOMER, DialCallStatus: "no-answer" }, d);
    return true;
  }
  if (t.startsWith("/owner")) {
    const r = await onSms({ To: business.twilioNumber, From: business.ownerPhone, Body: t.replace("/owner", "").trim() }, d);
    const m = r.body.match(/<Message>([\s\S]*)<\/Message>/);
    if (m) console.log(yellow(`  📲 To ${business.ownerName}: ${unxml(m[1]!)}`));
    return true;
  }
  const photo = t.startsWith("/photo");
  const body = photo ? t.replace("/photo", "").trim() : t;
  const params: Record<string, string> = { To: business.twilioNumber, From: CUSTOMER, Body: body };
  if (photo) Object.assign(params, { NumMedia: "1", MediaUrl0: `https://example.test/photo-${++photoCount}.jpg` });
  const r = await onSms(params, d);
  const m = r.body.match(/<Message>([\s\S]*)<\/Message>/);
  if (m) console.log(green(`  ${business.name}: ${unxml(m[1]!)}`));
  return true;
}

console.log(`\n${business.name} · AI front desk simulator ${dim(useAi ? "(using OpenAI)" : "(offline rules; set OPENAI_API_KEY for the real AI)")}`);
console.log(dim("Type as the customer. /call = missed call, /photo <text> = send a photo, /owner <text> = text as the owner, /reset, /quit\n"));

if (script) {
  await say("/call");
  for (const line of script) {
    console.log(`  You: ${line}`);
    await say(line);
  }
} else {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  await say("/call");
  for (;;) {
    const line = await rl.question("  You: ");
    if (!(await say(line))) break;
  }
  rl.close();
}
