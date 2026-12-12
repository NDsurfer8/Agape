# Going live

Everything you do once, then what you do for each new business. Do these in order; the Twilio registration takes the longest, so start it on day 1.

Never paste keys or tokens into chat, code or files in this repo. They go only where this guide says.

## What it costs to run (check current prices)

| Item | Cost |
| --- | --- |
| Twilio number | about $1.15 a month per business |
| Texts | about $0.008 per text segment, plus carrier fees (roughly $0.003 each) |
| Twilio registration, per business | $4.50 brand + $15 campaign review (one time), then $1.50–$10 a month |
| Firebase (Blaze plan) | usually $0 at this size; it's pay-as-you-go with a free allowance |
| OpenAI (gpt-4o-mini) | well under a cent per conversation |
| Netlify | free plan is enough |

A Growth client at $299 a month typically costs you under $15 a month to run.

---

## Part 1: one-time setup

### 1. Business basics (day 1)
- [ ] Pick the final name. It goes on your Twilio registration, so change it before step 3, not after. "BookBack" is a placeholder.
- [ ] Get an EIN from the IRS (free, online, minutes): search "IRS apply for EIN". Twilio's registration needs a real business with an EIN.
- [ ] Buy the domain and set up a business email (e.g. hello@yourname.com). Then replace "contact us through the form" in `site/privacy.html` and `site/terms.html` with that email.

### 2. Website (day 1)
- [ ] Merge the branch into `main`. Netlify publishes `site/` automatically.
- [ ] In Netlify: Domain management → add your domain. Turn on HTTPS.
- [ ] In Netlify: Forms → enable form detection if it's off, then Forms → notifications → email yourself on new "trial" and "setup" submissions.
- [ ] Open the live site, send yourself a test through `/start`, and check it shows up under Forms → setup.

### 3. Twilio account and registration (start day 1, approval takes days to weeks)
You're a reseller ("ISV"): one Twilio account for you, and each client business registered under its own name.
- [ ] Sign up at twilio.com and upgrade from trial (add a card). Trial accounts can only text verified numbers.
- [ ] Console → Trust Hub → Customer Profiles: create your **Primary Customer Profile** with your business details and EIN. For business identity, choose **"ISV Reseller or Partner"**; without this you can't register clients later. Approval can take 72 hours or more; you can keep going meanwhile.
- [ ] Register your own brand and a small campaign too, so the texts you send owners (alerts, reports) are covered. Use the text in [Registration text](#registration-text) below.

### 4. Firebase (about 30 minutes)
On your computer, with Node 22 installed:
```
npm install -g firebase-tools
firebase login
```
- [ ] At console.firebase.google.com: create a project, then upgrade it to the **Blaze** plan (needed for functions and the hourly schedule). Set a budget alert (e.g. $25) under Billing.
- [ ] In the project: Build → Firestore Database → create, production mode, region `us-west1` or the default.
- [ ] In the repo: copy `.firebaserc.example` to `.firebaserc` and put your project id in it.
- [ ] Store the three secrets. Each command asks you to paste the value; it isn't saved anywhere in the repo:
```
firebase functions:secrets:set OPENAI_API_KEY
firebase functions:secrets:set TWILIO_ACCOUNT_SID
firebase functions:secrets:set TWILIO_AUTH_TOKEN
```
The Twilio values are on the Twilio Console home page.
- [ ] Deploy:
```
cd functions && npm install && npm test && cd ..
firebase deploy --only functions,firestore:rules
```
The first deploy asks for `PUBLIC_BASE_URL`. Enter `https://us-central1-YOUR-PROJECT-ID.cloudfunctions.net` (no slash at the end; use your region if you changed it). Twilio's requests are checked against this, so it must match exactly.
- [ ] After deploy, the output lists the `voice`, `voiceStatus` and `sms` URLs and the `hourly` schedule.

### 5. Test on your own phone first
- [ ] Do Part 2 below with yourself as the business, using a second phone (or a friend) as the customer: call, don't answer, text back and forth, book, reply 1 to the reminder, text PAUSE and RESUME from the owner phone.
- [ ] Logs: Firebase console → Functions → Logs. Twilio Console → Monitor → Logs → Messaging, for any text that didn't arrive.

---

## Part 2: each new business (about 30 minutes of your time, plus registration wait)

1. **They fill in `/start`.** You get the "setup" form email. Call them, go through their prices and hours together.
2. **Copy their settings.** In Netlify → Forms → setup, open their submission and copy the `settings` field into a file, e.g. `signup.json` (keep it out of the repo).
3. **Register their brand and campaign in Twilio.** Trust Hub → switch to a new **Secondary Customer Profile** for their business, with *their* legal name, EIN (or use the Sole Proprietor option if they have none) and address, then register their brand and campaign with the [registration text](#registration-text). Their texts to customers can't go out until the campaign is approved.
4. **Buy a local number** for them (Phone Numbers → Buy, pick their area code). Add it to the Messaging Service that belongs to their campaign.
5. **Point the number at your functions** (Phone Numbers → the number):
   - Voice, "A call comes in": Webhook, `POST`, `https://…cloudfunctions.net/voice`
   - Messaging: in their Messaging Service → Integration, choose "Send a webhook" with `https://…cloudfunctions.net/sms` (or "Defer to sender's webhook" and set the same URL on the number).
6. **Make their settings file and save it:**
```
cd functions
npm run activate -- ../signup.json +18085550199
npm run add-business -- ../businesses/their-business.json
```
`activate` turns the sign-up into settings and checks them; open the file it writes and fix anything first. `add-business` saves it to Firestore. Re-run `add-business` any time you change their prices or hours; their PAUSE/BLOCK settings are kept.
7. **Connect their calls.**
   - "Keep my number": they set up conditional call forwarding (forward when busy or unanswered) to their new Twilio number. Most carriers: dial `*71` + the number, or set it in the carrier's app; it varies, so check with their carrier.
   - "New number": they use the Twilio number on their ads, cards and Google profile. It rings their phone first.
8. **Test together:** you call their number, let it go to the text, book a fake job, then cancel it by texting them. Show them PAUSE, BLOCK and STATUS.

Try a business in the terminal any time without Twilio: `npm run simulate -- --business ../businesses/their-business.json`.

---

## Registration text

Copy into Twilio's campaign form for each business, replacing the brackets. Write it in plain words; reviewers reject vague or mismatched descriptions.

**Use case:** Low Volume Mixed (or Mixed). Customer care plus appointment reminders.

**Campaign description:**
> [Business name], a [trade] business in [area], texts customers who call the business and can't reach the owner. The texts answer questions about the business's services, share the business's own price ranges, offer open appointment times and confirm bookings. Customers with a booking get a reminder the day before (reply 1 to confirm, 2 to change), one review request after the job, and at most one follow-up if they asked for a price but didn't book. Messages are sent by [your company name] on behalf of [Business name].

**How customers opt in (message flow):**
> Customers start the conversation by calling [Business name] at [number]. When the call isn't answered, the caller hears "Sorry we missed you. We've just sent you a text so we can help right away," then receives a text identifying [Business name] that includes "Reply STOP to opt out." Customers reply to continue; no texts are sent to anyone who hasn't called or texted the business. Customers who book are told they'll get a reminder. Opt-out (STOP) and help (HELP) keywords are honored automatically. Privacy policy: https://[your domain]/privacy. Terms: https://[your domain]/terms.

**Sample messages** (use their real business name):
1. Hi, this is [Business name]! Sorry we missed your call. What can we help you with? Reply here and we'll get you booked. (Reply STOP to opt out)
2. Pool cleaning usually runs $120–$160. I can book you for: 1) Thu Dec 17, 10:00 AM  2) Thu Dec 17, 1:00 PM  3) Fri Dec 18, 9:00 AM. Which works? Just reply 1, 2 or 3.
3. Hi Sam, reminder from [Business name]: Pool cleaning tomorrow, Thu Dec 17, 10:00 AM. Reply 1 to confirm or 2 to change the time.
4. Hi Sam, thanks for choosing [Business name]! If you were happy with the job, a quick review would mean a lot: [review link]

**Opt-out message:** You're unsubscribed from [Business name] texts and won't get any more. Reply START to resubscribe.
**Help message:** [Business name] booking texts. For help, call [owner number]. Reply STOP to opt out. Msg & data rates may apply.

Twilio sends the STOP, START and HELP replies, not our code (the code only records who opted out). Set these two messages in their Messaging Service → Opt-Out Management (Advanced Opt-Out) so they match what you registered. In the form, tick "messages include links" and "phone numbers".

**Your own campaign** (texts to business owners): use case Customer Care / Account Notifications; opt-in is the sign-up form's consent checkbox at `/start` and `/#trial`.

Not covered by this registration: seasonal win-back or promo texts to past customers. Those are marketing and need written marketing consent and their own campaign.

---

## Troubleshooting

| What you see | Likely cause |
| --- | --- |
| Calls work, texts never arrive | Campaign not approved yet, or the number isn't in the campaign's Messaging Service. Twilio Monitor → Logs shows error 30034 for unregistered numbers. |
| Twilio shows 403 errors on the webhook | `PUBLIC_BASE_URL` doesn't match the URL in Twilio exactly (region, project id, trailing slash). |
| Texts reply but nothing books | The business has no open hours in the next `daysAhead` days, or they're paused/blocked. Text STATUS from the owner phone. |
| Reminders or reports never go out | The business's package doesn't include them (`automations` in their settings), or they're paused. Check Functions → Logs for "Scheduled job failed". |
