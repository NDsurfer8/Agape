/** Price ranges come from the owner's own rules, never from the AI. */
import type { Service } from "./types.ts";

export interface Estimate {
  low: number;
  high: number;
  text: string;
}

const roundTo5 = (n: number) => Math.round(n / 5) * 5;
const money = (n: number) => `$${n.toLocaleString("en-US")}`;

/** Whether a quantity is needed before this service can be priced. */
export function needsQuantity(service: Service): boolean {
  return service.pricing.type === "per_unit";
}

/**
 * The range to tell the customer, or null when the owner quotes on site
 * or a per-unit service has no usable quantity yet.
 */
export function estimate(service: Service, quantity?: number): Estimate | null {
  const p = service.pricing;
  if (p.type === "quote") return null;
  let low: number, high: number;
  if (p.type === "flat") {
    low = p.low;
    high = p.high;
  } else {
    if (quantity === undefined || !Number.isFinite(quantity) || quantity <= 0) return null;
    low = quantity * p.lowPerUnit;
    high = quantity * p.highPerUnit;
    if (p.minimum !== undefined) {
      low = Math.max(low, p.minimum);
      high = Math.max(high, p.minimum);
    }
  }
  low = roundTo5(low);
  high = roundTo5(high);
  if (high < low) [low, high] = [high, low];
  const text = low === high ? money(low) : `${money(low)}–${money(high)}`;
  return { low, high, text };
}
