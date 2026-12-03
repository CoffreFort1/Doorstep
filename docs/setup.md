# Putting Doorstep online for a real deal

This sets up a real, private Doorstep on the internet: your agent signs in as the broker, and you and anyone helping you sign in as clients. Plan on an hour or two the first time.

## Before you start: who owns what

**Whoever runs the server can technically see everything on it**, including the broker's *Private* documents. If you set this up for your own sale, tell your agent, or have the agent own the accounts. For a trial between you and your agent this is usually fine, but it should be said out loud.

## What you'll need

| Service | What for | Rough cost |
|---|---|---|
| [Supabase](https://supabase.com) | Database and file storage | Free plan |
| [Fly.io](https://fly.io) | Runs the website and the document reader | Roughly $15–25/month |
| [Resend](https://resend.com) | Sends links and codes by email | Free plan |
| A domain you own (e.g. `yourname.com`) | Needed for Resend to send email to anyone. Also gives you a nice address like `doorstep.yourname.com` | About $12/year |
| [Anthropic](https://console.anthropic.com) (optional) | Plain-English written answers in "Ask about your deal" | A few cents per question |

Prices change, so check before committing.

## Step 0: your values list

Keep these in a password manager. **Never paste them into chat, email or the code.**

- **APP_SECRET**: `openssl rand -hex 32`, or 64 random letters and digits from a password manager. It encrypts every stored file; **if you lose it, the files can't be decrypted**.
- **DB_APP_PASSWORD**: 24+ random letters and digits.
- **SETUP_KEY**: `openssl rand -hex 16`. A one-time key for creating the broker account.

## Step 1: Supabase

1. Create a project named `doorstep`. Save the database password it generates.
2. Click **Connect** and copy the **Direct connection** URI. Put the database password in it and add `?sslmode=require` at the end. That is **DATABASE_URL_ADMIN**.
3. **DATABASE_URL** is the same URI, but with user `doorstep_app` and the password DB_APP_PASSWORD.
4. **Project Settings → Database → SSL Configuration → Download certificate**. Turn on **Enforce SSL** if it's offered.
5. **Storage → New bucket** called `doorstep-files`, with **Public OFF**.
6. **Storage → Settings → S3 connection**:
   - Note the **Endpoint** (S3_ENDPOINT) and the **Region** (S3_REGION).
   - Create an **access key**: S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY.
7. Optional: turn off the **Data API** if offered. Doorstep doesn't use it, and setup removes its access to the tables anyway.

## Step 2: Resend

1. **Domains → Add domain**, for example `mail.yourname.com`.
2. Add the DNS records Resend shows where your domain is managed. Wait for **Verified**.
3. Create an **API key** (RESEND_API_KEY).
4. Choose **EMAIL_FROM**, for example `Doorstep <no-reply@mail.yourname.com>`.

## Step 3: Fly.io

1. Sign up, add a card, install the command-line tool (https://fly.io/docs/flyctl/install/), and run `fly auth login`.
2. Get the code:

   ```bash
   git clone https://github.com/CoffreFort1/Doorstep.git
   cd Doorstep
   ```

3. Create the app. If the name is taken, choose another and change `app =` in `fly.toml` to match.

   ```bash
   fly apps create doorstep-staging
   ```

4. Add your values (edit the right-hand sides):

   ```bash
   fly secrets set --stage \
     DATABASE_URL_ADMIN='postgresql://postgres:...@db.....supabase.co:5432/postgres?sslmode=require' \
     DATABASE_URL='postgresql://doorstep_app:...@db.....supabase.co:5432/postgres?sslmode=require' \
     DB_APP_PASSWORD='...' APP_SECRET='...' SETUP_KEY='...' \
     APP_URL='https://doorstep-staging.fly.dev' \
     S3_ENDPOINT='https://.....supabase.co/storage/v1/s3' S3_REGION='...' S3_BUCKET='doorstep-files' \
     S3_ACCESS_KEY_ID='...' S3_SECRET_ACCESS_KEY='...' \
     RESEND_API_KEY='...' EMAIL_FROM='Doorstep <no-reply@mail.yourname.com>' \
     ANTHROPIC_API_KEY='...'
   ```

5. Add the database certificate from Step 1.4:

   ```bash
   fly secrets set --stage DATABASE_SSL_CA="$(cat ~/Downloads/prod-ca-2021.crt)"
   ```

6. Deploy, and run one website machine and one document-reader machine:

   ```bash
   fly deploy
   ```

   ```bash
   fly scale count web=1 worker=1
   ```

7. Check the worker log. You should see `starting clamd` (the virus scanner), then `[worker] started`.

   ```bash
   fly logs --process-group worker
   ```

## Step 4: your agent creates the broker account

1. Send your agent this link (with your SETUP_KEY): `https://doorstep-staging.fly.dev/setup?key=YOUR-SETUP-KEY`
2. They enter their name, firm, the phone number clients should call, their email, and a password.
3. They're asked to turn on **two-step sign-in** with an authenticator app (required on a real server).

The key only works once: after that, nobody else can create a broker account.

## Step 5: the agent sets up your sale

1. **New deal**: enter the address and pick the **Listing** checklist.
2. **Add client**: enter your name and email. You get an email with your link.
3. Upload documents into **Please review** or **For their records**, each with a one-line note. **Private (only you)** is for the agent's own notes.
4. For steps you need to sign, the agent pastes the signing link from their DocuSign, Dropbox Sign or dotloop into that step.

## Step 6: you open your page

1. Open the link in your email and press **Email me a code**.
2. Type the code in. Your phone or computer is then remembered for 30 days.
3. Invite family or an attorney from the bottom of your page if you like.

## Optional: your own address

To use `doorstep.yourname.com` instead of `.fly.dev`:
1. Run `fly certs add doorstep.yourname.com` and add the DNS record it shows.
2. Change APP_URL with `fly secrets set APP_URL=https://doorstep.yourname.com`.

## If something goes wrong

| Problem | Fix |
|---|---|
| Deploy fails at "release command" | Check DATABASE_URL_ADMIN and the certificate. If it mentions the network, use Supabase's **Session pooler** string (user becomes `postgres.PROJECTID`; in DATABASE_URL `doorstep_app.PROJECTID`). |
| Setup page says the key isn't right | Use the exact link with `?key=` and the SETUP_KEY you set. |
| Codes or invites don't arrive | Check the domain is **Verified** in Resend, and look in spam. Run `fly logs` to see errors. |
| Uploads say "Checking for viruses…" for a long time | The worker is down or still downloading the virus database. Run `fly logs --process-group worker`. |
| Scans say "not searchable" | They will be once the worker reads them. For older uploads, run `fly ssh console --process-group worker -C "npm run reprocess"`. |

To update after code changes, run `fly deploy` from the Doorstep folder.
