/** Firebase entry point: three HTTPS functions that Twilio calls. */
import { onRequest, type Request } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { defineSecret, defineString } from "firebase-functions/params";
import * as logger from "firebase-functions/logger";
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import type { Response } from "express";
import { onSms, onVoice, onVoiceStatus, type HandlerDeps, type HandlerResult } from "./handlers.ts";
import { OpenAiLlm } from "./llm.ts";
import { runHourly } from "./scheduled.ts";
import { FirestoreStore } from "./store.ts";
import { TwilioSms, validTwilioRequest } from "./twilio.ts";

initializeApp();

const TWILIO_ACCOUNT_SID = defineSecret("TWILIO_ACCOUNT_SID");
const TWILIO_AUTH_TOKEN = defineSecret("TWILIO_AUTH_TOKEN");
const OPENAI_API_KEY = defineSecret("OPENAI_API_KEY");
/** A current small, fast OpenAI chat model. */
const OPENAI_MODEL = defineString("OPENAI_MODEL", { default: "gpt-4o-mini" });
/** The public base URL of these functions, e.g. https://us-central1-myproject.cloudfunctions.net */
const PUBLIC_BASE_URL = defineString("PUBLIC_BASE_URL");

const secrets = [TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, OPENAI_API_KEY];

let deps: HandlerDeps | null = null;
function getDeps(): HandlerDeps {
  if (!deps) {
    deps = {
      store: new FirestoreStore(getFirestore()),
      sms: new TwilioSms(TWILIO_ACCOUNT_SID.value(), TWILIO_AUTH_TOKEN.value()),
      llm: new OpenAiLlm(OPENAI_API_KEY.value(), OPENAI_MODEL.value()),
      now: () => Date.now(),
      baseUrl: PUBLIC_BASE_URL.value().replace(/\/$/, ""),
      log: (msg, extra) => logger.warn(msg, extra),
    };
  }
  return deps;
}

function twilioHandler(path: string, handle: (params: Record<string, string>, d: HandlerDeps) => Promise<HandlerResult>) {
  return onRequest({ secrets, cors: false, maxInstances: 10, timeoutSeconds: 30 }, async (req: Request, res: Response) => {
    if (req.method !== "POST") {
      res.status(405).send("Method not allowed");
      return;
    }
    const d = getDeps();
    const params = Object.fromEntries(Object.entries((req.body ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
    const url = `${d.baseUrl}/${path}`;
    if (!validTwilioRequest(TWILIO_AUTH_TOKEN.value(), req.get("X-Twilio-Signature"), url, params)) {
      logger.warn("Rejected a request without a valid Twilio signature", { path });
      res.status(403).send("Forbidden");
      return;
    }
    try {
      const out = await handle(params, d);
      res.status(out.status).type("text/xml").send(out.body);
    } catch (e) {
      logger.error("Webhook failed", { path, error: String(e) });
      // Fail quietly to the caller/texter; Twilio logs the error for us too.
      res.status(200).type("text/xml").send(`<?xml version="1.0" encoding="UTF-8"?><Response/>`);
    }
  });
}

export const voice = twilioHandler("voice", onVoice);
export const voiceStatus = twilioHandler("voiceStatus", onVoiceStatus);
export const sms = twilioHandler("sms", onSms);

/** Reminders, review requests, follow-ups and reports. Each job checks the business's local time itself. */
export const hourly = onSchedule({ schedule: "every 60 minutes", secrets, timeoutSeconds: 300, maxInstances: 1 }, async () => {
  await runHourly(getDeps());
});
