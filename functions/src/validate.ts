/** Checks a business's settings before they're saved. Returns plain problems to fix; empty means OK. */
import { minutesOf } from "./time.ts";
import type { Business } from "./types.ts";

export const E164 = /^\+[1-9]\d{7,14}$/;

export function settingsProblems(b: Business): string[] {
  const problems: string[] = [];
  if (!b.id || !/^[a-z0-9-]+$/.test(b.id)) problems.push("id: lowercase letters, numbers and dashes only");
  if (!b.name?.trim()) problems.push("name: required");
  if (!b.ownerName?.trim()) problems.push("ownerName: required");
  if (!E164.test(b.ownerPhone ?? "")) problems.push("ownerPhone: use +1XXXXXXXXXX format");
  if (!E164.test(b.twilioNumber ?? "")) problems.push("twilioNumber: use +1XXXXXXXXXX format");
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
    if (!s.id || !s.name?.trim()) problems.push("services: every service needs an id and a name");
    if (ids.has(s.id)) problems.push(`services: duplicate id ${s.id}`);
    ids.add(s.id);
    const p = s.pricing;
    if (p?.type === "flat" && !(p.low > 0 && p.high >= p.low)) problems.push(`${s.id}: flat price needs low > 0 and high >= low`);
    if (p?.type === "per_unit") {
      if (!p.quantityQuestion) problems.push(`${s.id}: per_unit needs a quantityQuestion`);
      if (!p.unit) problems.push(`${s.id}: per_unit needs a unit`);
      if (!(p.lowPerUnit > 0 && p.highPerUnit >= p.lowPerUnit)) problems.push(`${s.id}: per-unit price needs low > 0 and high >= low`);
    }
    if (!p || !["flat", "per_unit", "quote"].includes(p.type)) problems.push(`${s.id}: pricing type must be flat, per_unit or quote`);
    if (s.jobMinutes !== undefined && !(s.jobMinutes >= 15)) problems.push(`${s.id}: jobMinutes at least 15`);
  }
  let anyHours = false;
  for (const [day, windows] of Object.entries(b.hours ?? {})) {
    for (const [open, close] of windows ?? []) {
      anyHours = true;
      if (!/^\d\d:\d\d$/.test(open) || !/^\d\d:\d\d$/.test(close) || minutesOf(close) <= minutesOf(open)) problems.push(`hours.${day}: "${open}"–"${close}" isn't a valid window`);
    }
  }
  if (!anyHours) problems.push("hours: add at least one open day");
  if (b.reviewLink !== undefined && !/^https:\/\/\S+$/.test(b.reviewLink)) problems.push("reviewLink: must start with https://");
  return problems;
}
