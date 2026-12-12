/** Minimal Twilio helpers: request signature checks, TwiML, and sending a text. No SDK needed. */
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Twilio signs each webhook: HMAC-SHA1 over the full URL plus every POST
 * parameter (sorted by name, name+value appended), keyed with the auth token.
 */
export function twilioSignature(authToken: string, url: string, params: Record<string, string>): string {
  const data = Object.keys(params)
    .sort()
    .reduce((acc, k) => acc + k + params[k], url);
  return createHmac("sha1", authToken).update(Buffer.from(data, "utf8")).digest("base64");
}

export function validTwilioRequest(authToken: string, signature: string | undefined, url: string, params: Record<string, string>): boolean {
  if (!signature) return false;
  const expected = Buffer.from(twilioSignature(authToken, url, params));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

const escapeXml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

export const twiml = {
  empty: () => `<?xml version="1.0" encoding="UTF-8"?><Response/>`,
  message: (text: string) => `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${escapeXml(text)}</Message></Response>`,
  dial: (to: string, actionUrl: string, timeoutSeconds: number, callerId?: string) =>
    `<?xml version="1.0" encoding="UTF-8"?><Response><Dial timeout="${timeoutSeconds}" answerOnBridge="true" action="${escapeXml(actionUrl)}" method="POST"${
      callerId ? ` callerId="${escapeXml(callerId)}"` : ""
    }><Number>${escapeXml(to)}</Number></Dial></Response>`,
  sayAndHangUp: (text: string) =>
    `<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="Polly.Joanna">${escapeXml(text)}</Say><Hangup/></Response>`,
};

export interface SmsSender {
  send(from: string, to: string, body: string): Promise<void>;
}

/** Sends through Twilio's REST API. */
export class TwilioSms implements SmsSender {
  constructor(private accountSid: string, private authToken: string, private fetchImpl: typeof fetch = fetch) {}
  async send(from: string, to: string, body: string): Promise<void> {
    const res = await this.fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${this.accountSid}/Messages.json`, {
      method: "POST",
      headers: {
        authorization: `Basic ${Buffer.from(`${this.accountSid}:${this.authToken}`).toString("base64")}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ From: from, To: to, Body: body.slice(0, 1500) }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error(`Twilio ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
}
