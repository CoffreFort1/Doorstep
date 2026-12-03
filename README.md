# Doorstep

A private page for each property deal, shared between a real-estate broker and their client. The broker sees all their deals, what's waiting on whom, and who to call today. The client, who may be older or not technical, gets one calm page: their broker's name and phone, a progress ring, the one next step, a box to ask questions in plain English, their to-do list, their documents and a message thread.

This is the real-product build of the Doorstep prototype (`Doorstep_Deal_Room.html`). It keeps the prototype's layout, colours and large, readable type, and adds real sign-in, a database and private file storage. This edition supports **one broker**.

**Try it:** [open the test playground in GitHub Codespaces](https://codespaces.new/CoffreFort1/Doorstep). See [docs/playground.md](docs/playground.md) for what to try.
**Use it for real:** follow [docs/setup.md](docs/setup.md).

## Who signs in, and how

| Person | How they sign in |
|---|---|
| **Broker** | Email and password, plus a 6-digit code from an authenticator app (required on a real server). Signed out after 30 minutes idle. |
| **Client** | No password. Their personal link arrives by email. The first time on each phone or computer, they get a 6-digit code by email; that device then stays signed in for 30 days. |
| **Family or attorney** ("helpers") | Same as the client, with their own link. Can be **view only** (read and ask questions) or **can act** (upload, tick off steps, send messages). The client or the broker invites them. |

A forwarded link is useless without the code sent to the right email. The broker can send a new link (the old one stops working) or remove someone; access ends immediately.

## What's in it

**Broker:**
- Deal cards with progress rings, and a "Who to call today" panel. It flags messages waiting for a reply, open questions, new uploads, and clients who haven't opened their link.
- Checklist templates: listing, purchase, lease, 1031 exchange.
- Documents in sections: **Please review**, **For their records**, **Signed**, **From the client**, and **Private (only you)**. Each document gets a one-line note for the client and shows who has viewed it.
- Steps the client signs can carry a link from the broker's e-signature tool (DocuSign, Dropbox Sign, dotloop…).
- Messages, questions on documents, **what the client searched for** (searches that found nothing are in red), and an activity log you can export.
- **See client view**: the client's page exactly as they see it.
- **Copy client link**, to send it by text.

**Client:**
- The call button, the progress ring and the big next-step button:
  - "Take a photo or choose a file" uploads straight from a phone camera.
  - "Review and sign" opens the document or the signing link, then "I've signed it" ticks the step off.
- **Ask about your deal**, by typing or speaking. It searches only their own documents, including scanned pages (OCR), and shows the matching passage highlighted. With an Anthropic API key it also writes a short plain-English answer citing each document.
- Messages, questions on any document, inviting family or an attorney, and printing.

## How it's kept private

- **The database enforces who sees what** (Postgres row-level security, `db/002_security.sql`):
  - A client sees only their own deal.
  - **Private documents never reach clients or helpers**, not even through search or the AI.
  - View-only helpers can't upload, message or tick off steps.
  - Only the broker sees the activity log and the search log.
- **Files** are encrypted before storage and opened only through 5-minute links tied to one person. Each link is checked again when it's used.
- **The activity log can't be edited**, and deal data is never hard-deleted.
- **Sign-in codes** are stored as keyed hashes, expire in 10 minutes, and are limited to 5 tries.
- **Creating the broker account** needs a one-time setup key, so nobody else can claim a freshly deployed server.

`npm test` runs 33 tests against real Postgres covering these rules. During development, two rules were deliberately broken to confirm that exactly the matching tests fail.

## Running it locally

You need Node 22+, PostgreSQL 16 and `poppler-utils` (optionally `tesseract-ocr` for scans).

```bash
cp .env.example .env     # set APP_SECRET and DB_APP_PASSWORD; add PLAYGROUND=true for demo mode
npm install
npm run db:migrate
npm run db:seed          # demo broker dana@demo.test / demo-password-1
npm run dev
```

## Not built yet

| Not built | Instead, for now | Later |
|---|---|---|
| Text messages | Links and codes go by email | Twilio, once texting registration is approved (1–3 weeks) |
| Signing inside Doorstep | A "sign" step links to the broker's own e-signature tool | A Dropbox Sign or DocuSign integration |
| Keeping files for each state's required period, then deleting them (the prototype's per-state rules) | — | — |
| Billing | — | Only needed when other brokers use it |
| More than one broker per server | One broker per server | Firms with several agents |
