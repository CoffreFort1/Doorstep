# Doorstep test playground

A private copy of Doorstep in GitHub Codespaces, with the demo deals from the prototype already loaded: Dana Ruiz (broker), Walter Hensley's building at 418 Prairie Ave with his daughter Karen helping, and Teresa Okafor's farm purchase. **Use fake documents only.**

## Open it

1. Go to https://github.com/CoffreFort1/Doorstep, click the green **Code** button, then **Codespaces → Create codespace on main**.
2. Wait about 5 minutes the first time. Doorstep opens in a new tab. If it doesn't, open the **Ports** tab at the bottom of the editor and click the globe next to port **3000**.

## Be the broker

On the sign-in page, click **Sign in as dana@demo.test** (password `demo-password-1`).

## Be the client

1. Click **Open the mailbox** in the yellow bar at the top.
2. Find the email to **walter@demo.test** and right-click its link → **Open in a private/incognito window**. That way you're the broker in one window and Walter in the other.
3. Click **Email me a code**. The code appears in the mailbox; type it in.

Do the same with **karen@demo.test** to be the helper, or **teresa@demo.test** to be the other client.

## Things to try

1. **As Walter**, press the big button. Read the listing agreement, then press **I've signed it**. The ring moves on.
2. **As Walter**, the next step asks for the tax bill. Upload any PDF or photo.
3. **As Walter**, ask *"How much is the commission?"* The answer comes from the listing agreement, with the words highlighted.
4. **As Dana**, open the deal:
   - Walter's upload is under **From the client**.
   - His search is under **What they asked**.
   - His actions are in **Activity**.
5. **Private documents.** Dana has a document called **Pricing notes** in *Private (only you)*. As Walter, it doesn't exist: not on his page, and not in search.
6. **As Dana**, click **See client view** to see Walter's page exactly as he does.
7. **As Dana**, add a step of kind "Client signs" and paste any https link as the signing link. As Walter, "Review and sign" opens that link.
8. **As Walter**, use **Invite family or an attorney**. The new person's link appears in the mailbox. Make them view only and check that they can't send messages.
9. **As Dana**, **Remove** Karen, then refresh Karen's window. She's locked out.

## Good to know

- **Start over:** in the editor's terminal, run `npm run playground:reset`.
- **AI-written answers** need an `ANTHROPIC_API_KEY` Codespaces secret (GitHub → Settings → Codespaces → Secrets), then a restart of the codespace. Without it you get highlighted passages.
- **Delete the codespace** at https://github.com/codespaces when you're done, to save your free hours.
- **What's relaxed in the playground:** the broker's two-step sign-in is optional, there's no virus scanning, and emails go to the mailbox page.
