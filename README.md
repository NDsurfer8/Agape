# AI Front Desk

**Missed calls become booked jobs.** When a customer calls a local service business and nobody picks up, they get a text within seconds. The assistant finds out what they need, quotes the owner's own price, offers three real open times, books the one they pick, and texts the owner a one-line summary.

```
📞 Customer calls → owner's phone rings → no answer
💬 "Hi, this is Aloha Pool Care! Sorry we missed your call. What can we help you with?"
   Customer: "my pool is turning green"
💬 "What's the address for the job?"           (asks only for what's missing)
💬 "Pool cleaning usually runs $120–$160. I can book you for:
    1) Sat Dec 12, 9:00 AM  2) Mon Dec 14, 8:00 AM  3) Tue Dec 15, 8:00 AM"
   Customer: "2"
💬 "You're booked for Mon Dec 14, 8:00 AM at 1450 Ala Moana Blvd."
📲 To owner: "New booking: Pool cleaning · Mon Dec 14, 8:00 AM · Maria · 1450 Ala Moana Blvd · est $120–$160"
```

## How it stays trustworthy

The AI only **reads** messages and **words** replies. Everything that matters is plain, tested code:

| Decided by code, from the owner's settings | Done by the AI |
|---|---|
| Prices (flat, per sq ft, or "quote on site") | Understanding what the customer said |
| Open times (hours, job length, lead time, existing bookings) | Writing a friendly reply |
| Booking (one booking per time, checked at the moment of booking) | Answering simple questions from the owner's FAQ |
| When to hand over to the owner | |

Every AI reply is checked before sending: if it drops an offered time or mentions a price that isn't the owner's, the plain template is sent instead. If the AI is down, the customer gets a polite holding reply and the owner is alerted. Nothing is ever double-booked.

Also built in: **STOP / START** opt-outs, never texting someone who opted out, no repeat texts for repeat calls (30-minute cooldown), photo (MMS) forwarding, "talk to a person" handover, a cap on long conversations, and Twilio signature checks on every webhook.

## Try it now (no accounts needed)

```bash
cd functions
npm install
npm run simulate                    # chat as a customer, offline rules
OPENAI_API_KEY=sk-... npm run simulate   # same, with the real AI
npm test                            # 89 tests
npm run simulate -- --business ../businesses/some-client.json   # try any business's settings
```

In the simulator: `/call` = missed call, `/photo text` = send a photo, `/owner text` = text as the owner (e.g. `/owner BLOCK Fri`), `/reset`, `/quit`.

## Owner commands (by text)

The owner texts the business's Twilio number from their own phone (`ownerPhone`):

| Text | What happens |
|---|---|
| `PAUSE` | The assistant stops: no missed-call texts, no replies, no bookings. Customer texts are forwarded to the owner. STOP still works. |
| `RESUME` | Back on. |
| `BLOCK Fri` | No new bookings that day. Also `today`, `tomorrow`, `12/18`, `Dec 18`. Existing bookings that day are kept, and the owner is told how many there are. |
| `UNBLOCK Fri` | Undo a block. |
| `STATUS` | Paused or on, blocked days, and this list. |
| `SEND <text>` | Sends the text to the customer exactly as written, even if it looks like a command. "Send me a photo…" is an ordinary message and is sent whole; SEND is dropped only when typed in capitals or in front of something command-like. |
| anything else | Sent to the customer from the **latest alert** (booking, handover or forwarded message). Each alert ends with "(Reply here to text Maria)" and the owner gets "Sent to Maria." back. |

Commands must be the whole text, in any capitals, with or without punctuation (`Status?` works). A longer sentence like "pause the weekly service until January" is sent to the customer. But a **short** text that looks like a command and isn't one exactly ("Paused", "pause please", "blocked fri") is **never** sent: the owner gets "Not sent. Did you mean PAUSE?" and can use `SEND` if they really meant it. Carrier words from the owner (`STOP`, `START`, `HELP`, `CANCEL`…) are never passed on either. Note that Twilio itself acts on them: if the owner texts `STOP` to the business number, Twilio stops all texts to the owner's phone, including booking alerts, until they text `START`. A `BLOCK` whose day can't be read is answered, never sent to a customer. Once the owner has texted a customer, the assistant stays out of that conversation. Only text is passed on, not photos.

The latest alert decides who a reply goes to, so if two alerts arrive close together, check the name in "Sent to …". These settings live in `businesses/{id}/owner/state`, so re-running `add-business` doesn't undo them.

## Automations

Switched on per business under `automations` in the settings (missing means off); an hourly scheduled run does the work in the business's own time zone. Customer texts never go out while the business is paused, or to anyone who opted out.

- **Reminders** (`reminders`): from 5 PM, each customer booked for tomorrow gets one text: "Reply 1 to confirm or 2 to change the time." 1 marks the booking confirmed; 2 tells the owner, whose next text goes to that customer. From 6 AM the owner gets one text listing today's jobs.
- **Review requests** (`reviews`, needs `reviewLink`): 2 to 26 hours after a job ends, the customer gets one text with the review link, only between 9 AM and 7 PM local time (an evening job is asked the next morning). Never for cancelled or rescheduling bookings or opted-out customers, and at most once per customer every 90 days.
- **Quote follow-ups** (`followUps`): a customer who got a price or times but went quiet gets one nudge 20–48 hours later, between 9 AM and 6 PM local time. Their reply gets fresh open times.
- **Monthly report** (`monthlyReport`): on the 1st, after 9 AM, the owner gets one text about last month: how many missed callers got a text, how many replied and booked, the estimated value of the work booked, and how many were handed to them.

## What you need to go live

| Account | What for | Rough cost (check current pricing) |
|---|---|---|
| **Twilio** | A phone number per business; calls and texts | ~$1–2/month per number, plus about 1¢ per text and per call minute |
| **Twilio A2P 10DLC registration** | **Required** for business texting to US numbers. Unregistered texts get blocked by carriers. | One-off brand and campaign fees plus a small monthly campaign fee. Approval takes days to weeks, so **start this first**. |
| **OpenAI API key** | Reading and wording messages | A few cents per conversation with a small model |
| **Firebase project on the Blaze plan** | Hosting the 3 webhooks and the database | Pay as you go; small usage is mostly within the free allowance |

For the A2P campaign, describe the use case as *"Customer care: replying to customers who called our business and didn't reach us; appointment booking. Customers opt out with STOP."*

## Setup

**Step-by-step go-live guide, including the Twilio registration text: [docs/go-live.md](docs/go-live.md).** The short version:

1. **Firebase**
   ```bash
   npm install -g firebase-tools
   firebase login
   cp .firebaserc.example .firebaserc       # put your project id in it
   firebase functions:secrets:set TWILIO_ACCOUNT_SID
   firebase functions:secrets:set TWILIO_AUTH_TOKEN
   firebase functions:secrets:set OPENAI_API_KEY
   ```
2. **Deploy**
   ```bash
   cd functions && npm install && npm run deploy
   ```
   When asked, set `PUBLIC_BASE_URL` to your functions' base URL, e.g. `https://us-central1-YOUR-PROJECT.cloudfunctions.net` (shown after deploy; redeploy once if needed). Optionally set `OPENAI_MODEL` (default `gpt-4o-mini`) to a current small model.
3. **Twilio number** (Console → Phone Numbers → your number):
   - *A call comes in*: Webhook, `POST`, `{PUBLIC_BASE_URL}/voice`
   - *A message comes in*: Webhook, `POST`, `{PUBLIC_BASE_URL}/sms`
   - Attach the number to your registered A2P messaging service.
4. **Add the business.** Owners fill in `/start` on the website (pick a trade, edit the suggested services and prices, set hours). Copy the `settings` field of their submission from Netlify → Forms → setup into a file, then:
   ```bash
   cd functions
   npm run activate -- ../signup.json +18085550199        # their Twilio number; writes businesses/<id>.json
   gcloud auth application-default login
   GOOGLE_CLOUD_PROJECT=YOUR-PROJECT npm run add-business -- ../businesses/<id>.json
   ```
   Both check phone formats, time zone, hours and prices first. `businesses/` is ignored by git because it holds owners' phone numbers. You can also start from `examples/pool-business.json` by hand.

### Trades

`site/trades.json` holds starter services and price ranges for pool service, mobile detailing, pressure washing and junk removal. The sign-up page loads it and the tests check every template works end to end. To add a trade, add an entry there; "Something else" lets owners type their own services.

### Two ways to connect the owner's phone

- **`ring_owner`** (simplest): the business advertises the Twilio number. Calls ring the owner's mobile for 18 seconds (the caller's number shows); unanswered calls get the text.
- **`missed_only`** (keep their existing number): the owner turns on *conditional / no-answer call forwarding* on their own line, pointing at the Twilio number. The code differs by carrier; search "[carrier] conditional call forwarding". Every call that arrives is a missed one and gets the text immediately.

## Business settings (`examples/pool-business.json`)

- `hours`: opening windows per weekday in the business's `timezone`
- `jobMinutes`: default job length (a service can override it); `leadTimeMinutes`: no bookings sooner than this; `daysAhead`: how far ahead to offer
- `services[].pricing`: `flat` (`low`/`high`), `per_unit` (rate per sq ft, room, window… with `quantityQuestion` and an optional `minimum`), or `quote` (no price by text)
- `faq` and `serviceArea`: facts the AI may use to answer questions
- `requireAddress`, `missedCallText`, `active`

## Code map

```
functions/src/
  engine.ts     conversation flow: what to ask, when to offer, booking, handover, reply checks
  llm.ts        the AI (OpenAI) + an offline rule-based stand-in
  pricing.ts    price ranges from the owner's rules
  slots.ts      open times from hours and bookings
  time.ts       time-zone maths (daylight saving included)
  handlers.ts   the 3 webhooks: /voice, /voiceStatus, /sms
  owner.ts      owner text commands (PAUSE, BLOCK...) and replies to customers
  twilio.ts     signature checks, TwiML, sending texts
  store.ts      Firestore (and in-memory for tests)
  scheduled.ts  hourly runner for jobs/ (reminders, reviews, followups, report)
  signup.ts     sign-up page answers → business settings
  validate.ts   checks settings before they're saved
  index.ts      Firebase wiring
functions/scripts/ simulate, activate, add-business
functions/test/ 89 tests
site/           website; start.html is the sign-up, trades.json the trade templates
firestore.rules  no direct client access; only the server reads and writes
```

## Next steps (in order of value)

1. **First pilots**: follow docs/go-live.md
2. **Owner dashboard**: see conversations, edit prices (stepping in and blocking days already work by text)
3. **Google Calendar sync**, so personal appointments block times too
4. **Stripe billing** and saving sign-ups straight to Firebase (today you copy them from Netlify)

*This is not legal advice: texting rules (TCPA, carrier rules) apply. Texting someone right after they called you, with a clear STOP option, is the common pattern, but check with a professional for your market.*
