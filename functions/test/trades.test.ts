import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handleInbound } from "../src/engine.ts";
import { estimate } from "../src/pricing.ts";
import { automationsFor, businessFromSignup, normalizePhone, slug, type Signup } from "../src/signup.ts";
import type { Service } from "../src/types.ts";
import { settingsProblems } from "../src/validate.ts";
import { ScriptedLlm, memoryDeps } from "./helpers.ts";

interface Trade { id: string; label: string; jobMinutes: number; faqHint: string; services: Service[] }
const { trades } = JSON.parse(readFileSync(new URL("../../site/trades.json", import.meta.url), "utf8")) as { trades: Trade[] };

const weekdays = { mon: [["08:00", "17:00"]], tue: [["08:00", "17:00"]], wed: [["08:00", "17:00"]], thu: [["08:00", "17:00"]], fri: [["08:00", "17:00"]] } as Signup["hours"];

function signup(t: Trade, extra: Partial<Signup> = {}): Signup {
  return {
    version: 1, trade: t.id, businessName: `Kai's ${t.label}`, ownerName: "Kai Akana", ownerPhone: "(808) 555-0100",
    timezone: "Pacific/Honolulu", hours: weekdays, jobMinutes: t.jobMinutes, services: t.services, package: "growth", callMode: "missed_only",
    ...extra,
  };
}

test("every trade template makes valid settings", () => {
  assert.ok(trades.length >= 4);
  for (const t of trades) {
    const b = businessFromSignup(signup(t), "+18085550199");
    assert.deepEqual(settingsProblems(b), [], t.id);
    assert.ok(t.label && t.faqHint, t.id);
  }
});

test("every priced service gives an estimate (per-unit ones for a typical amount)", () => {
  const typical: Record<string, number> = { "sq ft": 600, "sq ft of home": 2000, truckload: 0.5 };
  for (const t of trades) {
    for (const s of t.services) {
      const e = estimate(s, s.pricing.type === "per_unit" ? typical[s.pricing.unit] : undefined);
      if (s.pricing.type === "quote") assert.equal(e, null);
      else assert.ok(e && e.low > 0 && e.high >= e.low, `${t.id}/${s.id}`);
    }
  }
  const half = trades.find((t) => t.id === "junk-removal")!.services.find((s) => s.id === "load")!;
  assert.equal(estimate(half, 0.5)?.text, "$225–$300");
});

test("each trade goes from first text to offered times with its own price", async () => {
  for (const t of trades) {
    const b = businessFromSignup(signup(t), "+18085550199");
    for (const s of t.services) {
      const llm = new ScriptedLlm([{ serviceId: s.id, quantity: s.pricing.type === "per_unit" ? 1000 : null, address: "12 Kailua Rd", name: "Lani" }]);
      const { deps } = memoryDeps(llm);
      const r = await handleInbound(b, null, "+18085551234", `need ${s.name}`, [], deps);
      assert.match(r.reply ?? "", /1\) /, `${t.id}/${s.id}: ${r.reply}`);
      const e = estimate(s, 1000);
      if (e) assert.ok(r.reply!.includes(e.text), `${t.id}/${s.id} should quote ${e.text}: ${r.reply}`);
    }
  }
});

test("sign-up details are cleaned up: phone, id, first name, packages", () => {
  assert.equal(normalizePhone("(808) 555-0100"), "+18085550100");
  assert.equal(normalizePhone("1 808 555 0100"), "+18085550100");
  assert.equal(normalizePhone("+44 20 7946 0958"), "+442079460958");
  assert.equal(normalizePhone("555-0100"), "");
  assert.equal(slug("Kai's Pool & Spa Co."), "kai-s-pool-and-spa-co");
  const t = trades[0]!;
  const b = businessFromSignup(signup(t, { reviewLink: "https://g.page/r/abc/review" }), "808-555-0199");
  assert.equal(b.ownerName, "Kai");
  assert.equal(b.ownerPhone, "+18085550100");
  assert.equal(b.twilioNumber, "+18085550199");
  assert.deepEqual(b.automations, { reminders: true, reviews: true, followUps: true, monthlyReport: true });
  assert.deepEqual(automationsFor("front-desk", true), {});
  assert.equal(automationsFor("growth", false).reviews, false);
});

test("bad sign-ups are caught before saving", () => {
  const t = trades[0]!;
  const b = businessFromSignup(signup(t, { ownerPhone: "555", hours: {}, services: [], reviewLink: "g.page/x" }), "+18085550199");
  const p = settingsProblems(b).join("\n");
  assert.match(p, /ownerPhone/);
  assert.match(p, /hours/);
  assert.match(p, /services/);
  assert.match(p, /reviewLink/);
});
