# AI Front Desk (working name: BookBack)

Missed calls to local service businesses get an instant text; an AI assistant gathers the job, quotes the owner's own price, offers real open times, books, and texts the owner a summary. Target: home-service trades (pool, detailing, pressure washing, junk removal). Goal: ~$99–199/month per business.

## Layout
- `functions/` — Firebase Functions (TypeScript, Node 22, ESM). Twilio webhooks `/voice`, `/voiceStatus`, `/sms`.
  - `engine.ts` conversation flow; `owner.ts` owner text commands; `llm.ts` OpenAI + offline `RuleLlm`; `pricing.ts`; `slots.ts`; `time.ts`; `handlers.ts`; `twilio.ts`; `store.ts` (Firestore + in-memory); `index.ts` wiring.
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
- Owner texts: commands must be exact (any case/punctuation). Short command-looking texts are never relayed to a customer ("Not sent. Did you mean…?"); `SEND <text>` forces a relay (SEND is stripped only if all-caps or followed by something command-like, so "Send me a photo" is relayed whole). Carrier words (STOP/START/HELP…) from the owner are never relayed. Owner state (paused, blockedDates, replyTo) lives in `businesses/{id}/owner/state`, apart from settings.
- Never commit secrets. Secrets live in Firebase (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `OPENAI_API_KEY`).

## Status (Dec 11, 2026)
- Core engine + webhooks + owner text commands (PAUSE/RESUME/BLOCK/UNBLOCK/STATUS/SEND, reply relay) done; 49 tests passing; builds for deploy.
- Known limitation: owner replies go to whoever the latest alert was about; two close alerts can misroute. Possible fix: let the owner start a reply with the customer's name.
- Website merged (`site/`), not yet deployed. Name "BookBack" is a placeholder; no domain yet; legal pages say "contact us through the form" until a business email exists.
- Not done: Twilio account/number, A2P 10DLC registration (start early, takes days–weeks), Firebase project (Blaze), OpenAI key, deploy, first pilot business.

## Next to build
1. Reminders (scheduled function): day-before customer reminder (1 = confirm, 2 = reschedule), morning job summary to owner.
2. ~~Sales kit: outreach messages, demo video script.~~ Done (`docs/sales-kit.md`).
3. Later (~10 paying businesses): owner web dashboard, Stripe billing, self-serve signup, Google Calendar sync.
