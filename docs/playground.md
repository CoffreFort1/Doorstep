# Doorstep test playground

A private copy of Doorstep in GitHub Codespaces with demo data:

- **Ruiz Land & Commercial** brokerage, with owner **Dana** and agent **Marco**.
- Three deals: Walter Hensley's building at 418 Prairie Ave (his daughter Karen is helping), Teresa Okafor's farm, and Marco's client Erin.
- **Simulated DocuSign**, so you can try signing without a DocuSign account.

**Use fake documents only.**

## Open it

1. Go to https://github.com/CoffreFort1/Doorstep and click **Code → Codespaces → Create codespace on main**.
2. Wait about 5 minutes the first time. Doorstep opens in a new tab. If it doesn't, open the **Ports** tab at the bottom of the editor and click the globe next to port **3000**.

## Who to be

| Be | How |
|---|---|
| **Dana**, the brokerage owner | On the sign-in page, click **Dana (brokerage owner)** |
| **Marco**, an agent | Click **Marco (agent)** |
| **Walter**, a client | Click **Open the mailbox** in the yellow bar. Right-click the link in the email to walter@demo.test and choose **Open in a private/incognito window**. Press **Email me a code**; the code appears in the mailbox. |
| **A new brokerage** | Click **Create an account** on the sign-in page. Billing is simulated, so no invite code is needed: you add a pretend card and start a free trial. |
| **Doorstep staff** | Go to `/staff` (or use the link on the sign-in page) and click **Sign in as the demo staff member** (staff@demo.test / demo-password-1). |

Use separate windows (or a private window) to be two people at once.

## Things to try

1. **Signing with DocuSign (simulated).**
   1. As Dana, open **418 Prairie Ave** and click **Send for signature** on *Listing agreement*. Pick who signs, then **Continue in DocuSign**.
   2. Press **Send** on the simulated DocuSign page.
   3. As Walter, the top of his page says **Ready for your signature**. Press **Review and sign**, then **Sign**.
   4. Back on Doorstep, the signed copy appears under **Signed** and the step is ticked off. Dana's deal page shows "Signed by everyone".
2. **Owner versus agent.** Dana sees all three deals and can switch to **My deals**. Marco sees only 12 Elm St. Dana can reassign a deal from its page; Marco can't.
3. **Team.** As Dana, open **Team and settings** and invite an agent. The invitation appears in the mailbox; open it in a private window to join.
4. **Private documents.** Dana's *Pricing notes* (Private) never appear for Walter, not even in "Ask about your deal".
5. **The client page.** As Walter:
   - Upload the tax bill from the big button.
   - Ask *"How much is the commission?"*.
   - Send Dana a message.
   - Invite family.
6. **A brand-new brokerage.** Sign one up. It asks for a (pretend) card, starts a free trial, and can't see Ruiz's deals.

**Billing (simulated Stripe).**
1. As Dana, click **Billing** in the header. Her brokerage is on a free trial with 2 seats (Dana and Marco).
2. Click **Manage billing** to open the simulated Stripe portal. Try **Payment fails**: back in Doorstep, a banner warns that the brokerage becomes read-only after 7 days.
3. Try **Unpaid for 8 days (read-only)**: Dana can still open deals and documents, but creating a deal or sending a message is refused. Walter's page still works normally.
4. Try **Update card, payment succeeds**: everything unlocks at once.
5. Sign up a brand-new brokerage: it goes straight to **Add a card and start the free trial**. Invite an agent, and the seat count goes up.

**Staff console.** As staff, see every brokerage and its billing status. Open one to suspend it (its brokers are signed out, its clients aren't), comp it (free use), or re-check its billing. Each action asks for a reason and appears in the staff log.

## Good to know

- **Start over:** run `npm run playground:reset` in the editor's terminal.
- **What's relaxed in the playground:**
  - Two-step sign-in is optional (for brokers and staff).
  - Billing is simulated: no real card is charged. Add `BILLING=off` to `.env` to turn billing off.
  - There's no virus scanning.
  - Emails go to the mailbox page.
  - DocuSign is simulated (its pages say so in a yellow bar).
- **Delete the codespace** at https://github.com/codespaces when you're done.
