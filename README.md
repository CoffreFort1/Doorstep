# Doorstep

Software for real-estate brokerages. Each property deal gets a private page shared between the agent and their client.

- **Agents** see all their deals: what's waiting on whom, and who to call today.
- **Owners and office managers** see every deal in the brokerage.
- **The client**, who may be older or not technical, gets one calm page: their agent's name and phone, a progress ring, the one next step, a box to ask questions in plain English, their to-do list, their documents and messages.
- **DocuSign** signing happens right on the client's page.

It keeps the layout, colours and large, readable type of the Doorstep prototype (`Doorstep_Deal_Room.html`).

- **Try it:** [open the test playground in GitHub Codespaces](https://codespaces.new/CoffreFort1/Doorstep). It includes demo deals, simulated DocuSign and an in-app mailbox. See [docs/playground.md](docs/playground.md).
- **Put it online:** [![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/CoffreFort1/Doorstep). Follow [docs/render-setup.md](docs/render-setup.md) step by step.

## Who signs in, and how

| Person | How they sign in | Sees |
|---|---|---|
| **Brokerage owner** | Signs the brokerage up (with your invite code); password plus an authenticator code | Every deal in the brokerage; invites agents, makes admins, connects DocuSign |
| **Admin** (office manager) | Invited by the owner | Every deal in the brokerage; invites agents, reassigns deals |
| **Agent** | Invited by the owner or an admin | Their own deals |
| **Client** | No password. A personal link by email, plus a 6-digit code emailed the first time on each device (then remembered for 30 days) | Their own deal only |
| **Family or attorney** ("helpers") | Same as the client, with their own link. Either **view only** or **can act** (upload, tick off steps, message, sign) | That one deal |

Brokerages are completely sealed from each other.

## DocuSign

1. An owner or admin connects the brokerage's own DocuSign account once, under **Team and settings**.
2. On a deal, the agent clicks **Send for signature** on a document and picks the signers (the client, then any helpers).
3. DocuSign's screen opens so the agent can place signature fields and press **Send**.
4. The client sees **Ready for your signature** on their Doorstep page and signs there. DocuSign doesn't email them separately.
5. When everyone has signed, the signed PDF (with DocuSign's certificate of completion) files itself under **Signed**, and the checklist step ticks itself.

Doorstep confirms every status change with DocuSign itself. It never trusts what arrives in a webhook or a return link. A worker also checks unfinished envelopes every 15 minutes, in case a webhook is missed, and keeps each brokerage's DocuSign connection alive.

## How it's kept private

- **The database enforces who sees what** (Postgres row-level security, `db/002_security.sql`), not only the app code:
  - brokerages are isolated from each other
  - agents see only their own deals
  - clients see only their own deal, and never the broker's **Private** documents (not even through search or the AI)
  - view-only helpers can't make changes
- **Files** are encrypted before storage and opened only through 5-minute links tied to one person, rechecked on every use.
- **DocuSign tokens** are encrypted and unreadable to the web app's database account.
- **The activity log can't be edited**, and deal data is never hard-deleted.
- **Sign-up needs an invite code** until billing is turned on. Deactivating an agent or suspending a brokerage signs them out immediately.

`npm test` runs 83 tests against real Postgres and fake DocuSign and Stripe servers. They cover the permission rules, brokerage isolation, sign-in, the full signing flow, billing (trial, seats, grace period, read-only, webhooks) and the staff console. During development, rules were deliberately broken to confirm that exactly the matching tests fail.

## Running it locally

You need Node 22+, PostgreSQL 16 and `poppler-utils` (optionally `tesseract-ocr` for scans).

```bash
cp .env.example .env     # set APP_SECRET and DB_APP_PASSWORD; add PLAYGROUND=true for demo mode
npm install
npm run db:migrate
PLAYGROUND=true npm run db:seed   # owner dana@demo.test, agent marco@demo.test, password demo-password-1
npm run dev
```

## Billing

One Stripe subscription per brokerage, priced **per active agent**.

- A new brokerage adds a card in Stripe Checkout and gets a **14-day free trial**. Nothing can be created until the card is added.
- Adding, deactivating or reactivating an agent updates the seat count on the subscription.
- If a payment fails or the subscription ends, there's a **7-day grace period** with a warning banner. After that the brokerage is **read-only**: brokers can view and download everything but can't change or send anything. Clients keep full use of their pages throughout.
- Owners and admins manage their card, invoices and cancellation in Stripe's customer portal (**Billing** in the header).
- Like DocuSign, Stripe is the source of truth. After every webhook, return from Checkout or portal visit, and every 12 hours, Doorstep re-reads the subscription from Stripe. Webhook signatures are checked, and the event body is never trusted. Brokers can't change billing state: those columns aren't granted to the web app's database role.
- Billing turns on only when `STRIPE_SECRET_KEY`, `STRIPE_PRICE_PER_AGENT` and `STRIPE_WEBHOOK_SECRET` are all set. Until then every brokerage is free and sign-up needs the invite code. Brokerages that signed up before billing was turned on are marked free ("comped") and can be switched in the staff console.

## Staff console

`/staff` is for you and your team, not brokers.

- Only emails listed in `STAFF_EMAILS` can create a staff account (from an emailed one-time link) or use one. Taking an email off the list locks that person out immediately.
- A password and an authenticator app are required, with a separate cookie and a 30-minute idle timeout.
- You can see every brokerage with its owner, agents, deal counts, billing status and last activity, and search and filter by status.
- You can **suspend** a brokerage (its brokers are signed out and blocked; clients keep their pages), **comp** it (free use for pilots and partners), and **re-check its billing** with Stripe, with links to the customer in Stripe's dashboard.
- Every action needs a reason and is written to an append-only staff log. The console shows counts and contacts only, never deal contents or documents.

## Not built yet

- **Text messages** for sign-in codes, via Twilio. Business texting needs a registration that takes 1–3 weeks.
- **Document retention per state**, with automatic deletion when the period ends.
