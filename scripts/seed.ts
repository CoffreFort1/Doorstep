// Demo data for the test playground (never for real use).
//   npm run db:seed
// Owner: dana@demo.test, agent: marco@demo.test (password demo-password-1). Client links are in the playground mailbox.
// Staff console: staff@demo.test (same password). Billing is simulated: Dana's brokerage starts on a free trial.
import "./load-env";
import { withAdmin, closePools } from "../lib/db";
import { createFirmWithOwner, createBrokerInvite, acceptBrokerInvite, getSessionUser } from "../lib/auth";
import * as deals from "../lib/services/deals";
import * as people from "../lib/services/people";
import * as docs from "../lib/services/documents";
import * as checklist from "../lib/services/checklist";
import * as talk from "../lib/services/conversation";
import { drainJobs } from "../worker/processor";
import { makePdf } from "../tests/fixtures";

if (process.env.NODE_ENV === "production" && process.env.PLAYGROUND !== "true") {
  console.error("Refusing to load demo data outside the test playground."); process.exit(1);
}
// Playground staff account (also added to codespaces that already have the demo deals).
if (process.env.PLAYGROUND === "true") {
  const { createStaffUserDirect } = await import("../lib/staff-auth");
  await createStaffUserDirect("staff@demo.test", "Sam Staff (demo)", "demo-password-1");
}
const exists = await withAdmin(async (db) => (await db.query("select 1 from users where email = 'dana@demo.test'")).rowCount);
if (exists) { console.log("Demo data is already loaded."); await closePools(); process.exit(0); }

const firm = await createFirmWithOwner({ firmName: "Ruiz Land & Commercial", email: "dana@demo.test", name: "Dana Ruiz", password: "demo-password-1", phone: "(555) 201-4478" });
const b = { userId: firm.userId, ip: "127.0.0.1" };
const idOf = (email: string) => withAdmin(async (db) => ({ userId: (await db.query("select id from users where email = $1", [email])).rows[0].id as string, ip: "127.0.0.1" }));

// --- 418 Prairie Ave (listing) -----------------------------------------------
const d1 = (await deals.createDeal(b, { address: "418 Prairie Ave", city: "Sterling", state: "CO", template: "listing" })).id;
await people.addPerson(b, d1, { email: "walter@demo.test", name: "Walter Hensley", phone: "(555) 318-0921", role: "client" });
await people.addPerson(b, d1, { email: "karen@demo.test", name: "Karen Hensley-Moore", role: "helper", relation: "Daughter", canAct: true });

const up = (title: string, section: string, note: string | null, pages: string[]) =>
  docs.uploadDocument(b, d1, { fileName: `${title}.pdf`, title, section, note: note ?? undefined, data: makePdf(pages) });
const listing = await up("Listing agreement", "review", "This is our agreement for me to sell the building. Please read it and sign when ready.", [
  "Terms\nSeller Walter Hensley grants Ruiz Land & Commercial the exclusive right to sell 418 Prairie Avenue, Sterling, Colorado,\nfor a term of 180 days at a list price of $640,000.",
  "Commission\nCommission of 6 percent of the sale price is due at closing.\nSeller signature and date. Broker signature and date."]);
const inspection = await up("Property inspection report", "records", "The pre-listing inspection. Nothing for you to do; buyers will see it.", [
  "Summary\nTwo-story brick commercial building built in 1952, ground-floor retail with two upstairs apartments.\nOverall condition fair to good for age.",
  "Roof\nMembrane roof installed around 2009. Ponding water and a small leak observed above the rear stairwell.\nRecommend repair before sale; estimated cost $4,500 to $7,000."]);
await up("Upstairs apartment leases", "records", "The current leases for apartments A and B, so buyers know the rent.", [
  "Apartment A lease\nTenant Rosa Delgado. Monthly rent $875. Lease ends June 30 2027. Tenant pays electric.",
  "Apartment B lease\nTenant James Pike. Month-to-month tenancy at $820 per month. Security deposit $820 held by owner."]);
const flyer = await up("Marketing flyer draft", "review", "A draft of the flyer buyers will see. Tell me if anything looks wrong.", [
  "For sale: 418 Prairie Avenue. Main Street brick building, 4,800 square feet,\nground floor retail plus two rented apartments. Asking $640,000."]);
const disclosure = await up("Seller disclosure form", "review", "A form about what you know of the building. Karen can help you fill it in.", [
  "Disclosure\nSeller to disclose known defects including roof leaks, water damage, foundation movement,\nenvironmental hazards and boundary disputes."]);
await up("Pricing notes", "private", null, ["Private broker notes: comparable sales suggest $600,000 to $655,000. Do not share."]);
await drainJobs();

const page1 = (await deals.getDealForBroker(b, d1)).items;
const step = (label: string) => page1.find((i: { label: string }) => i.label === label)!.id;
await checklist.updateItem(b, step("Review and sign the listing agreement"), { docId: listing.id });
await checklist.updateItem(b, step("Fill in the seller disclosure"), { docId: disclosure.id });
await checklist.updateItem(b, step("Review the marketing flyer"), { docId: flyer.id });
await checklist.setDone(b, step("Send copies of current leases"), true);
await checklist.setDone(b, step("Buyer inspection"), true);

const walter = await idOf("walter@demo.test"), karen = await idOf("karen@demo.test");
await talk.sendMessage(b, d1, "Walter, the listing agreement is ready for you. It is the first thing on your page.");
await talk.sendMessage(walter, d1, "Dana I got your email. Karen is coming Sunday and we will look at it together.");
await talk.sendMessage(karen, d1, "Hi Dana, Karen here. Dad asked about the roof leak, is that a problem for the price?");
await talk.addComment(karen, inspection.id, { text: "Is this the leak Dad had patched in 2021?", page: 2 });

// --- Harlan Farm (1031 purchase) ------------------------------------------------
const d2 = (await deals.createDeal(b, { address: "Harlan Farm, 160 acres", city: "Logan County", state: "CO", template: "x1031" })).id;
await people.addPerson(b, d2, { email: "teresa@demo.test", name: "Teresa Okafor", phone: "(555) 742-1180", role: "client" });
await docs.uploadDocument(b, d2, { fileName: "contract.pdf", title: "Purchase contract", section: "review", note: "The contract for the farm. Read it and tell me any questions.",
  data: makePdf(["Price and terms\nBuyer Teresa Okafor agrees to purchase Harlan Farm, 160 acres in Logan County, for $1,120,000\nwith closing on or before February 20 2027.",
    "Water rights\nSale includes 120 shares of the North Sterling Irrigation District and two registered wells."]) });
await drainJobs();

// --- A second agent with their own deal (Dana, the owner, sees it too) ------------
const inviteToken = await createBrokerInvite(firm.firmId, firm.userId, "marco@demo.test", "agent");
const marcoSession = await acceptBrokerInvite(inviteToken, { name: "Marco Diaz", password: "demo-password-1", phone: "(555) 201-7730" });
const marco = { userId: (await getSessionUser(marcoSession))!.id, ip: "127.0.0.1" };
const d3 = (await deals.createDeal(marco, { address: "12 Elm St", city: "Sterling", state: "CO", template: "sale" })).id;
await people.addPerson(marco, d3, { email: "erin@demo.test", name: "Erin Novak", role: "client" });
await docs.uploadDocument(marco, d3, { fileName: "offer.pdf", title: "Purchase contract", section: "review", note: "Your offer on 12 Elm St. Please review before we send it.",
  data: makePdf(["Purchase contract\nBuyer Erin Novak offers $415,000 for 12 Elm St, Sterling CO.\nEarnest money: $8,000. Closing within 30 days of acceptance."]) });
await drainJobs();

// --- Playground: connect Dana's brokerage to the simulated DocuSign ------------------
if (process.env.PLAYGROUND === "true") {
  const { FAKE_TOKEN, internalBase } = await import("../lib/dev/fake-docusign");
  const { encryptString } = await import("../lib/crypto");
  await withAdmin((db) => db.query(
    `insert into docusign_connections(firm_id, account_id, account_name, base_uri, access_token_enc, refresh_token_enc, expires_at, connected_by, connected_by_email)
     values ($1, 'playground', 'Simulated DocuSign (playground)', $2, $3, $3, now() + interval '10 years', $4, 'dana@demo.test')`,
    [firm.firmId, internalBase().replace(/\/restapi.*$/, ""), encryptString(FAKE_TOKEN), firm.userId]));
}

// --- Playground: Dana's brokerage is on a simulated free trial (10 days left), 2 seats ---------
if (process.env.PLAYGROUND === "true" && process.env.BILLING !== "off") {
  const { createSimSubscription } = await import("../lib/dev/fake-stripe");
  const { applySubscription } = await import("../lib/billing");
  await applySubscription(firm.firmId, createSimSubscription({ firmId: firm.firmId, email: "dana@demo.test", name: "Ruiz Land & Commercial", seats: 2, trialDays: 10 }) as never);
}

await closePools();
console.log(`
Demo data loaded.
  Brokerage owner: dana@demo.test / demo-password-1   (sees every deal in the brokerage)
  Agent:           marco@demo.test / demo-password-1  (sees only his own deal)
  Clients (Walter, Karen, Teresa, Erin) open their pages from the links in the playground mailbox.
  Staff console:   /staff with staff@demo.test / demo-password-1
`);
