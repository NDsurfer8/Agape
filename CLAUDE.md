# AI Front Desk (working name: BookBack)

Missed calls to local service businesses get an instant text; an AI assistant gathers the job, quotes the owner's own price, offers real open times, books, and texts the owner a summary. Target: home-service trades (pool, detailing, pressure washing, junk removal). Goal: ~$99–199/month per business.

## Layout
- `functions/` — Firebase Functions (TypeScript, Node 22, ESM). Twilio webhooks `/voice`, `/voiceStatus`, `/sms`.
  - `engine.ts` conversation flow; `llm.ts` OpenAI + offline `RuleLlm`; `pricing.ts`; `slots.ts`; `time.ts`; `handlers.ts`; `twilio.ts`; `store.ts` (Firestore + in-memory); `index.ts` wiring.
  - `npm test` (node:test via tsx), `npm run typecheck`, `npm run simulate` (terminal demo, no accounts), `npm run add-business -- file.json`.
- `examples/pool-business.json` — sample business settings.
- `site/` — static marketing site for Netlify (`netlify.toml` at root publishes `site/`). Generated pages are plain HTML; edit directly.

## Design rules (keep these)
- The AI only reads messages and words replies. Prices, open times, bookings and handoffs are decided by plain code from the business's settings.
- Every AI reply goes through `checkedReply`: must keep offered times, must not introduce a price not in the plain template; otherwise the template is sent.
- Bookings are keyed by start time in Firestore and created in a transaction (no double-booking).
- STOP/START handled; opted-out numbers are never texted; missed-call text has a 30-minute cooldown.
- All webhooks verify the Twilio signature against `PUBLIC_BASE_URL`.
- Firestore rules deny all client access; only the server touches data.
- Never commit secrets. Secrets live in Firebase (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `OPENAI_API_KEY`).

## Status (Dec 11, 2026)
- Core engine + webhooks done, 30 tests passing, builds for deploy.
- Website built (PR #2), not yet deployed. Name "BookBack" is a placeholder; no domain yet; legal pages say "contact us through the form" until a business email exists.
- Not done: Twilio account/number, A2P 10DLC registration (start early, takes days–weeks), Firebase project (Blaze), OpenAI key, deploy, first pilot business.

## Next to build
1. Owner commands by text from `ownerPhone`: `PAUSE` / `RESUME`, `BLOCK <day>`, reply-to-customer relay from booking alerts.
2. Reminders (scheduled function): day-before customer reminder (1 = confirm, 2 = reschedule), morning job summary to owner.
3. Sales kit: outreach messages, demo video script.
4. Later (~10 paying businesses): owner web dashboard, Stripe billing, self-serve signup, Google Calendar sync.
