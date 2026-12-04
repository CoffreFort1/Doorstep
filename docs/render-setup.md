# Putting Doorstep online (Render + Supabase + Resend + DocuSign)

This puts Doorstep on the internet for real brokerages. You click and paste; there are no commands to type. Plan on 1–2 hours the first time, most of it waiting for email-domain checks.

| Service | What it does | Rough monthly cost |
|---|---|---|
| [Render](https://render.com) | Runs the website (`doorstep-web`) and the background worker (`doorstep-worker`) that reads documents, scans for viruses and talks to DocuSign | about $7 + $25 |
| [Supabase](https://supabase.com) | Database and encrypted file storage | Free to start; **$25 once real customer files are stored**, because daily backups need the Pro plan |
| [Resend](https://resend.com) + a domain you own | Sends sign-in codes and invitations | Free plan + about $12/year for the domain |
| [DocuSign Developer](https://developers.docusign.com) | Signing | Free while testing (see Step 5 for going live) |
| [Anthropic](https://console.anthropic.com) (optional) | Plain-English answers in "Ask about your deal" | A few cents per question |

Prices change, so check each site.

Keep a private note (a password manager is best) for the values you collect. **Never paste them into chat or email.**

---

## Step 1: Supabase (database and file storage)

1. Sign up at supabase.com and click **New project**.
   - Name: `doorstep`
   - Region: the US region nearest you
   - Let it generate a strong database password, and **save it**.
2. When the project is ready, click **Connect** at the top. Under **Session pooler**, copy the connection string. It starts with `postgresql://postgres.` and ends with `:5432/postgres`.
   - Replace `[YOUR-PASSWORD]` with the database password.
   - Add `?sslmode=require` to the end.
   - This is **DATABASE_URL_ADMIN**.
3. **Project Settings → Database → SSL Configuration → Download certificate.** Open the downloaded `.crt` file in a text editor and copy all of it, including the `-----BEGIN` and `-----END` lines. This is **DATABASE_SSL_CA**.
4. **Storage → New bucket** named `doorstep-files`, with **Public bucket turned OFF**.
5. **Storage → Settings** (S3 connection):
   - Turn S3 access on.
   - Copy the **Endpoint** as **S3_ENDPOINT** and the **Region** as **S3_REGION**.
   - Click **New access key**, and save the two values as **S3_ACCESS_KEY_ID** and **S3_SECRET_ACCESS_KEY**.
6. Optional: **Project Settings → Data API**: turn it off if offered. Doorstep never uses it, and setup removes its table access anyway.

Never use Supabase's `service_role` key anywhere.

## Step 2: Resend (email)

1. Sign up at resend.com and go to **Domains → Add domain**, for example `mail.yourdomain.com`.
2. Add the DNS records it shows where you bought the domain. Wait for **Verified**.
3. Go to **API Keys → Create** and save it as **RESEND_API_KEY**.
4. Decide **EMAIL_FROM**, for example `Doorstep <no-reply@mail.yourdomain.com>`.

## Step 3: DocuSign developer account (for testing signing)

1. Create a free developer account at https://developers.docusign.com.
2. In the developer admin, open **Apps and Keys → Add App and Integration Key**, and name it `Doorstep`.
3. On the app's page:
   - Under **Authentication**, choose **Authorization Code Grant**, then **Add Secret Key**. Copy the secret now; it's shown only once. This is **DOCUSIGN_SECRET_KEY**.
   - Copy the **Integration Key** (a long ID). This is **DOCUSIGN_INTEGRATION_KEY**.
   - Under **Redirect URIs**, add `https://doorstep-web.onrender.com/api/docusign/callback`. If Render gives your site a different address in Step 4, come back and change this to match.
   - **Save**.

## Step 4: Render (one click)

1. Sign up at render.com **with your GitHub account**, and allow it to see the **CoffreFort1/Doorstep** repository. This is needed because the repository is private.
2. Open this link:
   **https://render.com/deploy?repo=https://github.com/CoffreFort1/Doorstep**
   (or in the Render dashboard: **New → Blueprint →** choose the Doorstep repository).
3. Render reads `render.yaml` and shows the two services and the values it needs. Fill in:

   | Asked for | What to paste |
   |---|---|
   | APP_URL | `https://doorstep-web.onrender.com` (the address Render shows for doorstep-web; if the name was taken it will differ) |
   | DATABASE_URL_ADMIN | from Step 1.2 |
   | DATABASE_SSL_CA | the whole certificate from Step 1.3 |
   | S3_ENDPOINT, S3_REGION, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY | from Step 1.5 |
   | RESEND_API_KEY, EMAIL_FROM | from Step 2 |
   | DOCUSIGN_INTEGRATION_KEY, DOCUSIGN_SECRET_KEY | from Step 3 |
   | ANTHROPIC_API_KEY | optional; leave empty for now if you don't have one |
   | STAFF_EMAILS | your own email (comma-separated for more people): who can use the staff console |
   | STRIPE_SECRET_KEY, STRIPE_PRICE_PER_AGENT, STRIPE_WEBHOOK_SECRET | leave empty for now; Step 7 sets them up |

4. Click **Deploy Blueprint**. The first build takes about 10 minutes. Render builds the app, sets up the database tables and permission rules, then starts both services.
5. In Render, open **doorstep-worker → Logs**. After a few minutes you should see `starting clamd` (the virus scanner), then `[worker] started`.

**The secrets Render made for you:** open **Env Groups → doorstep-secrets**.
- **SIGNUP_CODE** is the invite code a brokerage needs to sign up while billing is off. Give it only to brokerages you've agreed to work with. Once billing is on (Step 7), anyone can sign up, but they must add a card first.
- **APP_SECRET** encrypts every stored file. Never change or delete it, and copy it into your password manager as a backup: if it's lost, the stored files can't be read.

## Step 5: First brokerage and DocuSign

1. Open your site and click **Create an account** on the sign-in page. Enter the brokerage name, your details and the invite code.
2. You'll be asked to set up **two-step sign-in** with an authenticator app (1Password, Google Authenticator, Authy). It's required for brokers.
3. Go to **Team and settings → Connect DocuSign**. Sign in with your DocuSign developer account and click **Allow**. It should then say **Connected**.
4. Create a deal, add yourself (a second email address) as the client, upload a PDF, and click **Send for signature**:
   - DocuSign opens. Drag a **Signature** field onto the document and press **Send**.
   - Open the client's link (it arrives by email) and press **Review and sign**.
   - Sign. You come back to Doorstep, the signed copy appears under **Signed**, and the step ticks itself.

**Going live with DocuSign for real customers.** The developer account is for testing; signatures made there aren't legally binding. When you're ready:
1. Ask DocuSign to promote your Doorstep app to production. This is called the **go-live** review. DocuSign requires a number of successful test calls first, which your Step 5 testing provides. It's requested from the app's page in **Apps and Keys**.
2. Once approved, in your production DocuSign account add the same redirect URI and create a production secret key.
3. In Render, set `DOCUSIGN_ENV` to `production` in **doorstep-secrets**, and update the key and secret on doorstep-web.

Each brokerage then connects **its own** DocuSign account under Team and settings. Their DocuSign plan needs to allow API/embedded signing; check this with DocuSign for each customer.

## Step 6: Your own address (optional)

1. In Render, open **doorstep-web → Settings → Custom Domains** and add `app.yourdomain.com`. Add the DNS record it shows.
2. Change **APP_URL** to `https://app.yourdomain.com` (doorstep-web → Environment).
3. Change the DocuSign redirect URI to `https://app.yourdomain.com/api/docusign/callback`.

## Step 7: Billing with Stripe (when you're ready to charge)

Until all three Stripe values are set, billing stays off: every brokerage uses Doorstep for free, and sign-up needs the invite code. Do this in Stripe's **test mode** first (the "Test mode" switch in the dashboard), then repeat it in live mode. Stripe's menu names change from time to time, so the exact labels may differ slightly.

1. Sign up at **stripe.com** and turn on **Test mode**.
2. **The price.** Go to **Product catalog → Add product**:
   - Name: `Doorstep`
   - Pricing: **Recurring**, **Monthly**, **per unit**, at your price per agent (for example $39)
   - Save, open the price, and copy its ID. It starts with `price_`. This is **STRIPE_PRICE_PER_AGENT**.
3. **The secret key.** Go to **Developers → API keys** and reveal the **Secret key**. It starts with `sk_test_`, or `sk_live_` in live mode. This is **STRIPE_SECRET_KEY**.
4. **The webhook.** Go to **Developers → Webhooks → Add endpoint** (or "Add destination"):
   - Endpoint URL: `https://doorstep-web.onrender.com/api/billing/webhook` (your APP_URL + `/api/billing/webhook`)
   - Events: `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`
   - Save, then reveal the **Signing secret**. It starts with `whsec_`. This is **STRIPE_WEBHOOK_SECRET**.
5. **The customer portal.** Go to **Settings → Billing → Customer portal**. Allow customers to **update payment methods**, **view invoices** and **cancel subscriptions**, then **Save**. Doorstep's **Manage billing** button opens this page.
6. In Render, open **doorstep-web → Environment**, paste the three values, and save. The worker picks them up automatically.
7. Test it: sign up a new brokerage, click **Add a card and start the free trial**, and use Stripe's test card `4242 4242 4242 4242` with any future date and any CVC. You should come back to Doorstep on a 14-day trial. Invite an agent and check that the subscription in Stripe now has 2 seats.
8. When it all works, switch Stripe to live mode, repeat steps 2–5, and paste the live values into Render.

Brokerages that signed up before billing was turned on keep working for free (shown as **Comped** in the staff console). Remove the comp there when you want them to start paying: their owner is then asked to add a card.

## The staff console

Open `https://doorstep-web.onrender.com/staff` and click **First time, or forgot your password?**. Enter an email you listed in **STAFF_EMAILS**, open the link that arrives, and choose a password (12+ characters). Then set up your authenticator app.

From there you can see every brokerage, its owner, agents, deals and billing status. You can suspend a brokerage, give it free use ("comp"), or re-check its billing with Stripe. Every action needs a reason and is kept in the staff log.

## Before the first paying customer

- **Supabase Pro**, for daily backups. Test restoring a backup into a copy once.
- **Terms of service, privacy policy and a data-processing agreement**, reviewed by a lawyer. Brokerages will put clients' private documents here.
- **An independent penetration test** (roughly $3,000–10,000).
- **DocuSign go-live**, from Step 5.
- **Billing in live mode**, from Step 7, tested end to end in test mode first.

## If something goes wrong

| Problem | Fix |
|---|---|
| Deploy fails at "pre-deploy" | Usually the database address. Check DATABASE_URL_ADMIN (password filled in, `?sslmode=require` at the end) and that DATABASE_SSL_CA is the whole certificate. |
| "That invite code isn't right" | Copy SIGNUP_CODE exactly from Env Groups → doorstep-secrets. |
| Codes and invitations don't arrive | Check the domain shows **Verified** in Resend, and look in spam. Check doorstep-web → Logs for email errors. |
| Uploads say "Checking for viruses…" for a long time | Check that doorstep-worker is running, then read its Logs. The first start downloads the virus database (a few minutes). |
| "Connect DocuSign" shows an error | The redirect URI in DocuSign must exactly match `APP_URL` + `/api/docusign/callback`. |
| "Manage billing" shows a Stripe error | Save the customer portal settings in Stripe (Step 7.5), in the same mode (test or live) as your key. |
| A brokerage paid but Doorstep still asks for a card | Check the webhook in Stripe shows successful deliveries to `/api/billing/webhook`, and that STRIPE_WEBHOOK_SECRET matches it. In the staff console, open the brokerage and click **Re-check with Stripe**. |
| No staff setup email arrives | The email must be listed in STAFF_EMAILS on doorstep-web exactly (check spelling), and email must be working (see above). |
| The client's signing page says the link expired | Signing links last 5 minutes. Press **Review and sign** again. |

Updates: each time new code is pushed to the repository's `main` branch, Render rebuilds and redeploys automatically. Database changes apply before the new version goes live.
