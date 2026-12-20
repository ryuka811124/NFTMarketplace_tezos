import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { CONTRACTS, HOLDERS, ON_CHAIN } from "./fixture";

export interface Run {
  page: Page;
  /** Faults seen on the page so far. Any left at the end fail the test. */
  errors: string[];
  base: string;
  api: string;
  wallet: string;
  /** What was put on the stand-in IPFS node, by CID. */
  ipfs: Map<string, Buffer>;
  /** An extra picture, when the run was asked for pictures. */
  snap: (name: string) => Promise<void>;
}

interface Sent {
  to: string;
  /** In mutez. */
  amount: number;
  parameter: { entrypoint: string; value: unknown };
}

const connect = async ({ page, base }: Run, path: string) => {
  await page.goto(base);
  await page.evaluate(() => {
    localStorage.setItem("e2e.wallet", "1");
  });
  await page.goto(base);
  await page.getByRole("button", { name: /connect/i }).first().click();
  await page.locator(".wg-tile").first().click();
  await page.getByText("Signed in").first().waitFor();
  await page.goto(base + path);
};
/** Every operation the wallet was asked to send on this page. */
const sent = (page: Page) => page.evaluate(() => (window as unknown as { e2eSent: Sent[][] }).e2eSent);
const steps = (op: Sent[]) => op.map((x) => `${x.parameter.entrypoint}@${x.to}:${x.amount}`);
async function confirmed(page: Page) {
  const bad = page.getByText("Not completed", { exact: true }).locator("..");
  await page.getByText("Confirmed on Tezos.").or(bad).first().waitFor({ timeout: 60_000 });
  if (await bad.count()) throw new Error(`the site reported: ${await bad.first().innerText()}`);
}

export const tests: Record<string, (r: Run) => Promise<void>> = {
  "the main pages open": async ({ page, base }) => {
    for (const path of ["/", "/explore", "/explore?view=items", `/collection/${ON_CHAIN}`, `/item/${ON_CHAIN}/2`, "/item/azure-cove/100", "/drops", "/create", "/profile", "/settings", "/developers"]) {
      const res = await page.goto(base + path);
      assert.equal(res?.status(), 200, path);
      await page.locator("main h1, main h2").first().waitFor();
    }
    assert.equal((await page.goto(`${base}/item/nope/1`))?.status(), 404);
  },

  "a script written into the page does not run, and the site cannot be framed": async ({ page, base, errors }) => {
    const res = await page.goto(base);
    const csp = res!.headers()["content-security-policy"];
    assert.match(csp, /script-src 'self' 'nonce-[^']+' 'strict-dynamic';/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.notEqual((await page.goto(base))!.headers()["content-security-policy"], csp, "a fresh nonce every time");
    const ran = await page.evaluate(async () => {
      const box = document.createElement("div");
      box.innerHTML = `<img src="data:nothing" onerror="window.injected=1">`;
      document.body.append(box);
      const s = document.createElement("a");
      s.setAttribute("href", "javascript:window.injected=2");
      document.body.append(s);
      s.click();
      await new Promise((r) => setTimeout(r, 500));
      return (window as { injected?: number }).injected ?? 0;
    });
    assert.equal(ran, 0);
    assert.equal(errors.length, 2, errors.join("\n"));
    errors.length = 0;
  },

  "buy units of a listing": async (r) => {
    await connect(r, `/item/${ON_CHAIN}/2`);
    await r.page.getByRole("button", { name: /^buy now/i }).first().click();
    await r.page.getByRole("button", { name: "Confirm purchase" }).click();
    await confirmed(r.page);
    const [op] = await sent(r.page);
    assert.deepEqual(steps(op), [`buy@${CONTRACTS.market}:2500000`]);
  },

  "list, then be told when the wallet refuses": async (r) => {
    await connect(r, `/item/${ON_CHAIN}/1`);
    const list = () => r.page.getByRole("button", { name: "List for sale" });
    await list().first().click();
    await r.page.getByLabel("Price in tez").fill("12.5");
    await r.page.getByRole("spinbutton").fill("2");
    await r.page.evaluate(() => localStorage.setItem("e2e.refuse", "1"));
    await list().last().click();
    await r.page.getByText("You cancelled it in the wallet.").waitFor();
    await r.page.getByText("Not completed").waitFor({ state: "detached" });
    await r.page.evaluate(() => localStorage.removeItem("e2e.refuse"));
    await list().last().click();
    await confirmed(r.page);
    const [op] = await sent(r.page);
    assert.deepEqual(steps(op), [`update_operators@${CONTRACTS.art}:0`, `list_token@${CONTRACTS.market}:0`]);
    assert.match(JSON.stringify(op[1].parameter.value), /"12500000"/);
  },

  "offer on an item, a trait and a collection": async (r) => {
    await connect(r, `/item/${ON_CHAIN}/2`);
    await r.page.getByRole("button", { name: "Make offer" }).first().click();
    await r.page.getByLabel("Offer amount in tez").fill("3");
    await r.page.getByRole("button", { name: "Place offer" }).click();
    await confirmed(r.page);
    assert.deepEqual(steps((await sent(r.page))[0]), [`offer@${CONTRACTS.market}:3000000`]);

    await r.page.goto(`${r.base}/item/${ON_CHAIN}/2`);
    await r.page.locator('a[href*="?trait="]').first().click();
    await r.page.getByRole("button", { name: /^Offer on any of these/ }).click();
    await r.page.getByLabel("Offer amount in tez").fill("2");
    await r.page.getByRole("button", { name: "Place offer" }).click();
    await confirmed(r.page);
    const trait = (await sent(r.page))[0][0];
    assert.equal(trait.amount, 2_000_000);
    assert.match(JSON.stringify(trait.parameter.value), /"string":"[^"]+: [^"]+"/);

    await r.page.goto(`${r.base}/collection/${ON_CHAIN}`);
    await r.page.getByRole("button", { name: "Collection offer" }).click();
    await r.page.getByLabel("Offer amount in tez").fill("1");
    await r.page.getByRole("button", { name: "Place offer" }).click();
    await confirmed(r.page);
    assert.equal((await sent(r.page))[0][0].amount, 1_000_000);
  },

  "accept an offer and send an item": async (r) => {
    await connect(r, `/item/${ON_CHAIN}/1`);
    await r.page.getByRole("button", { name: "Accept" }).first().click();
    await confirmed(r.page);
    const [op] = await sent(r.page);
    assert.deepEqual(steps(op), [`update_operators@${CONTRACTS.art}:0`, `accept_offer@${CONTRACTS.market}:0`, `update_operators@${CONTRACTS.art}:0`]);

    await r.page.reload();
    await r.page.getByRole("button", { name: "Send" }).first().click();
    const go = r.page.getByRole("button", { name: "Send", exact: true }).last();
    assert.equal(await go.isDisabled(), true, "no address yet");
    await r.page.getByPlaceholder("tz1…").fill("tz1burnburnburnburnburnburnburjAYjjX");
    await go.click();
    await confirmed(r.page);
    assert.deepEqual(steps((await sent(r.page))[0]), [`transfer@${CONTRACTS.art}:0`]);
  },

  "offers show on the profile": async (r) => {
    await connect(r, "/profile");
    await r.page.getByRole("button", { name: /^offers/i }).click();
    await r.page.getByText("On your items").waitFor();
    await r.page.getByRole("button", { name: "Accept" }).first().waitFor();
  },

  "mint from a drop that is guarded against bots": async (r) => {
    await connect(r, "/drops");
    await r.page.getByText("End-to-end drop").first().waitFor();
    await r.page.getByRole("button", { name: /^Mint 1/ }).first().click();
    await confirmed(r.page);
    assert.deepEqual(steps((await sent(r.page))[0]), [`mint@${CONTRACTS.drops}:1500000`]);
    // The site solved the puzzle and passed the permit on.
    const args = JSON.stringify((await sent(r.page))[0][0].parameter.value);
    assert.match(args, /"prim":"Some".*edsig\w{90,}/);
  },

  "create a generated artwork and an uploaded game item": async (r) => {
    const review = async (name: string) => {
      await r.page.getByRole("button", { name: "Continue" }).click();
      await r.page.getByLabel("Name", { exact: true }).fill(name);
      await r.page.getByPlaceholder("Type (e.g. Material)").fill("Material");
      await r.page.getByPlaceholder("Value (e.g. Jade)").fill("Jade");
      await r.page.getByRole("spinbutton").first().fill("3");
      await r.page.getByRole("button", { name: "Continue" }).click();
      const mint = r.page.getByRole("button", { name: "Mint", exact: true });
      assert.equal(await mint.isDisabled(), true, "the rights must be confirmed first");
      await r.page.getByRole("checkbox").check();
      await mint.click();
    };
    const minted = async () => {
      await confirmed(r.page);
      await r.page.getByText(`is on Tezos`).waitFor();
      const op = (await sent(r.page)).at(-1)![0];
      const hex = JSON.stringify(op.parameter.value).match(/"bytes":"([0-9a-f]+)"/)![1];
      const uri = Buffer.from(hex, "hex").toString();
      return { op, uri, metadata: JSON.parse(r.ipfs.get(uri.slice("ipfs://".length))!.toString()) };
    };
    await connect(r, "/create");
    await r.page.getByRole("button", { name: "Continue" }).click();
    await review("Strata test");
    const art = await minted();
    assert.deepEqual(steps([art.op]), [`create@${CONTRACTS.studio}:0`]);
    assert.equal(art.metadata.name, "Strata test");
    assert.deepEqual(art.metadata.royalties.shares, { [r.wallet]: 750 });
    assert.match(r.ipfs.get(art.metadata.artifactUri.slice(7))!.toString(), /^<svg/);
    for (const f of art.metadata.formats) assert.ok(r.ipfs.has(f.uri.slice(7)), f.uri);

    await r.page.goto(`${r.base}/create?type=game`);
    await r.page.getByRole("button", { name: "Continue" }).click();
    await r.page.locator("input[type=file]").setInputFiles({ name: "die.png", mimeType: "image/png", buffer: await r.page.screenshot({ clip: { x: 0, y: 0, width: 500, height: 500 } }) });
    await review("Test die");
    const item = await minted();
    assert.deepEqual(steps([item.op]), [`create@${CONTRACTS.game}:0`]);
    assert.equal(item.metadata.mimeType, "image/png");
    assert.deepEqual(item.metadata.attributes, [{ name: "Material", value: "Jade" }, { name: "Usable in", value: "Backgammon" }]);
  },

  "demo items never reach the wallet": async (r) => {
    await connect(r, "/item/azure-cove/100");
    await r.page.getByRole("button", { name: "Make offer" }).first().click();
    await r.page.getByRole("button", { name: "Save demo offer" }).click();
    await r.page.getByText("Demo offer saved").waitFor();
    assert.deepEqual(await sent(r.page), []);
  },

  "sign in with the wallet": async (r) => {
    await connect(r, "/profile");
    const me = () => r.page.evaluate((api) => fetch(`${api}/v1/me`, { credentials: "include" }).then((x) => x.status), r.api);
    // A session that is gone can be opened again from the profile.
    await r.page.context().clearCookies();
    assert.equal(await me(), 401);
    // Reloading twice in a row must not lose the wallet.
    await r.page.reload({ waitUntil: "commit" });
    await r.page.reload();
    await r.page.getByRole("button", { name: "Sign in" }).click();
    await r.page.getByText("Signed in").first().waitFor();
    assert.equal(await me(), 200);
  },

  "an action waits for a wallet that is slow to come back": async (r) => {
    await connect(r, "/");
    await r.page.route("**/v1/me", async (route) => {
      await new Promise((ok) => setTimeout(ok, 8_000));
      await route.continue();
    });
    await r.page.goto(`${r.base}/item/azure-cove/100`);
    await r.page.getByRole("button", { name: "Report" }).click();
    await r.page.locator(".wg-tile").first().waitFor();
    // The wallet answers: the question goes away and the action goes on.
    await r.page.getByRole("button", { name: "Copyright claim" }).click();
    assert.equal(await r.page.locator(".wg-tile").count(), 0);

    // What the action changed shows, though nothing was loaded when it was asked for.
    await r.page.goto(`${r.base}/drops`);
    await r.page.getByRole("button", { name: "Remind me" }).last().click();
    await r.page.getByRole("button", { name: "Reminder on" }).click();
    await r.page.getByRole("button", { name: "Reminder on" }).waitFor({ state: "detached" });
  },

  "edit the profile and set alerts": async (r) => {
    await connect(r, "/settings");
    await r.page.getByLabel("Name", { exact: true }).fill("Test collector");
    await r.page.locator("input[type=file]").setInputFiles({ name: "me.png", mimeType: "image/png", buffer: await r.page.screenshot({ clip: { x: 0, y: 0, width: 300, height: 300 } }) });
    await r.page.locator('main img[src*="/v1/media/"]').waitFor();
    await r.page.getByRole("button", { name: "Save profile" }).click();
    await r.page.getByText("Profile saved").waitFor();
    await r.page.goto(`${r.base}/profile/${r.wallet}`);
    await r.page.getByRole("heading", { name: "Test collector" }).waitFor();
    await r.page.getByText("Traded with").waitFor();
    await r.snap("public-profile");

    // The floor is under the alert's price already, so it speaks at once.
    await r.page.goto(`${r.base}/collection/azure-cove`);
    await r.page.getByRole("button", { name: "Alert", exact: true }).click();
    await r.page.getByLabel("Alert price in tez").fill("9999999");
    await r.page.getByRole("button", { name: "Set alert" }).click();
    await r.page.getByText("Alert set").waitFor();
    await r.page.getByRole("button", { name: "Notifications, 2 unread" }).waitFor({ timeout: 45_000 }); // over the live stream; the other is about rent
    await r.page.getByRole("button", { name: "Notifications, 2 unread" }).click();
    await r.page.getByRole("button", { name: /floor is/ }).click();
    await r.page.getByRole("button", { name: "Notifications, 1 unread" }).waitFor();

    await r.page.goto(`${r.base}/drops`);
    await r.page.getByRole("button", { name: "Remind me" }).first().click();
    await r.page.getByRole("button", { name: "Reminder on" }).first().waitFor();
    await r.page.goto(`${r.base}/settings`);
    await r.page.getByText("Drop reminder:").waitFor();
  },

  "analytics of a collection": async (r) => {
    await r.page.goto(`${r.base}/collection/azure-cove`);
    await r.page.getByRole("button", { name: "analytics" }).click();
    for (const title of ["Holders by units held", "Largest holders", "Trait floors"]) await r.page.getByText(title, { exact: true }).first().waitFor();
    await r.page.getByText(/^\d+ (newest )?sales\. Each dot/).waitFor();
  },

  "analytics of a portfolio, and its tax file": async (r) => {
    await connect(r, "/profile");
    await r.page.getByRole("button", { name: "portfolio" }).click();
    await r.page.getByText("Realised gain", { exact: true }).waitFor();
    await r.page.getByText("1 sale, after fees").waitFor();
    const [file] = await Promise.all([r.page.waitForEvent("download"), r.page.getByRole("link", { name: /CSV/ }).first().click()]);
    assert.match(file.suggestedFilename(), /^terrastra-tz.+\.csv$/);
    const shown = await (await fetch(`${r.api}/v1/accounts/${r.wallet}/portfolio`)).json();
    assert.equal(shown.positions.find((p: { tokenId: number }) => p.tokenId === 1).cost, 10);
  },

  "a property's figures, documents and place on the map": async (r) => {
    await connect(r, "/explore?cat=estate");
    await r.page.getByRole("button", { name: "map", exact: true }).click();
    await r.page.getByRole("button", { name: "Zoom in" }).waitFor();
    await r.page.getByRole("link", { name: /Azure Cove Villas, / }).hover();
    await r.snap("property-map");
    await r.page.getByRole("link", { name: /Azure Cove Villas, / }).click();
    await r.page.getByText("Value of the whole property").waitFor();

    // This wallet is an admin, so it may act as the issuer.
    const pdf = Buffer.from("%PDF-1.4 the rent roll");
    await r.page.getByLabel(/^File/).setInputFiles({ name: "Rent roll 2026.pdf", mimeType: "application/pdf", buffer: pdf });
    await r.page.getByLabel("Who may open it").selectOption("holders");
    await r.page.getByRole("button", { name: "Add document" }).click();
    const [file] = await Promise.all([r.page.waitForEvent("download"), r.page.getByRole("button", { name: "Open Rent roll 2026" }).click()]);
    assert.equal(file.suggestedFilename(), "Rent roll 2026.pdf");
    const stream = await file.createReadStream();
    const got: Buffer[] = [];
    for await (const x of stream) got.push(x as Buffer);
    assert.deepEqual(Buffer.concat(got), pdf);

    await r.page.getByLabel("Appraised value ($)").fill("9000000");
    await r.page.getByLabel("Source").fill("Test Appraisers");
    await r.page.getByRole("button", { name: "Save figures" }).click();
    await r.page.getByText("Figures saved").waitFor();
    await r.page.getByText(/, Test Appraisers$/).waitFor();
    const chart = r.page.getByRole("img", { name: /^Appraised value and/ });
    await chart.scrollIntoViewIfNeeded();
    await chart.hover();
    await r.snap("property-tab");

    // Someone who is not signed in sees the document, and cannot open it.
    await r.page.context().clearCookies();
    const list = await (await fetch(`${r.api}/v1/collections/azure-cove/documents`)).json();
    assert.equal(list.documents[0].open, false);
    assert.equal((await fetch(`${r.api}/v1/documents/${list.documents[0].id}/link`, { method: "POST" })).status, 403);
  },

  "a property unit cannot be bought without an investor check": async (r) => {
    await connect(r, "/item/azure-cove/100");
    await r.page.getByText("Holding this lot requires investor verification.").waitFor();
    await r.page.getByRole("button", { name: /^buy now/i }).first().click();
    await r.page.getByText(/only verified investors can hold them/).waitFor();
    assert.equal(await r.page.getByRole("button", { name: "Confirm purchase" }).count(), 0);
    await r.page.getByRole("button", { name: "Verify now" }).click();
    await r.page.getByRole("button", { name: "Start verification" }).waitFor();
    assert.deepEqual(await sent(r.page), []);
  },

  "ask for an investor check, and approve it": async (r) => {
    await connect(r, "/settings");
    await r.page.getByRole("button", { name: "Check my status" }).click();
    await r.page.getByRole("button", { name: "Start verification" }).click();
    await r.page.getByText("Your check is open").waitFor();
    await r.snap("investor-check");
    await r.page.goto(`${r.base}/admin`);
    await r.page.getByRole("button", { name: "Investors" }).click();
    await r.page.getByLabel("What you checked").fill("Passport and letter from the bank");
    await r.page.getByRole("button", { name: "Approve" }).click();
    await r.page.getByRole("button", { name: "Add to the registry" }).click();
    await confirmed(r.page);
    const [op] = await sent(r.page);
    assert.deepEqual(steps(op), [`set_status@${CONTRACTS.registry}:0`]);
    assert.match(JSON.stringify(op[0].parameter.value), new RegExp(r.wallet));
    await r.snap("admin-investors");
  },

  "apply with a property, and accept it": async (r) => {
    await connect(r, "/create?type=estate");
    await r.page.getByRole("button", { name: "Continue" }).click();
    await r.page.getByRole("button", { name: "Continue" }).click();
    await r.page.getByPlaceholder("e.g. Riverside Commons").fill("Riverside Commons");
    await r.page.getByLabel("Property address").fill("Austin, Texas");
    await r.page.getByLabel("SPV legal name").fill("Riverside SPV LLC");
    await r.page.getByLabel("Valuation (USD)").fill("4200000");
    await r.page.getByLabel("Units to issue").fill("42000");
    await r.page.getByRole("button", { name: "Continue" }).click();
    await r.snap("property-review");
    await r.page.getByRole("button", { name: "Send application" }).click();
    await r.page.getByText("Application sent").waitFor();
    await r.page.goto(`${r.base}/admin`);
    await r.page.getByText("Riverside SPV LLC").waitFor();
    await r.snap("admin-application");
    await r.page.getByRole("button", { name: "Accept" }).click();
    await r.page.getByText("Nothing is waiting").waitFor();
  },

  "rent: pay in, share out, close and collect": async (r) => {
    await connect(r, "/admin");
    await r.page.getByRole("button", { name: "Rent", exact: true }).click();
    await r.page.getByLabel("Token number").fill("1");
    await r.page.getByLabel("Period").fill("Q1 2027");
    await r.page.getByLabel("Total in tez").fill("10");
    await r.page.getByLabel("Holders at block").fill("950");
    await r.page.getByRole("button", { name: "Work out the shares" }).click();
    await r.page.getByText(/^2 holders with 4/).waitFor();
    await r.snap("admin-rent");
    await r.page.getByRole("button", { name: "Pay it in" }).click();
    await confirmed(r.page);
    const card = (period: string) => r.page.locator(".panel", { hasText: `, ${period}` }).last();
    await card("Q4 2026").getByRole("button", { name: "Set the shares" }).click();
    await r.page.getByText("Shares set").waitFor({ timeout: 60_000 });
    await card("Extra").getByRole("button", { name: "Close it" }).click();
    await r.page.getByText("Holders can collect now").waitFor({ timeout: 60_000 });
    const ops = await sent(r.page);
    assert.deepEqual(ops.map((o) => steps(o)[0]), [`open@${CONTRACTS.rent}:10000000`, `allocate@${CONTRACTS.rent}:0`, `finalize@${CONTRACTS.rent}:0`]);
    const shares = JSON.stringify(ops[1][0].parameter.value);
    for (const [holder, mutez] of [[HOLDERS[0][0], "2250000"], [HOLDERS[1][0], "750000"]]) assert.ok(shares.includes(holder) && shares.includes(mutez), shares);

    await r.page.goto(`${r.base}/profile`);
    await r.page.getByRole("button", { name: "portfolio" }).click();
    await r.page.getByRole("button", { name: "Collect", exact: true }).click();
    await confirmed(r.page);
    assert.deepEqual(steps((await sent(r.page))[0]), [`claim@${CONTRACTS.rent}:0`]);
  },

  "the missing pieces of a set go to the cart": async (r) => {
    await connect(r, "/collection/grandmaster-sets");
    await r.page.getByRole("link", { name: "Set: Staunton Four" }).click();
    await r.page.getByRole("heading", { name: "Sets", exact: true }).waitFor();
    const sets = (await (await fetch(`${r.api}/v1/sets?address=${r.wallet}`)).json()).sets;
    const five = sets.find((s: { slug: string }) => s.slug === "four-materials");
    const gaps = five.pieces.filter((p: { cheapest: object | null }) => p.cheapest).length;
    assert.ok(gaps > 1);
    const card = r.page.locator("section", { hasText: "Four Materials" });
    await card.getByRole("button", { name: `Add ${gaps} missing pieces` }).scrollIntoViewIfNeeded();
    await r.snap("sets");
    await card.getByRole("button", { name: `Add ${gaps} missing pieces` }).click();
    await r.page.getByText(new RegExp(`^Cart ${gaps}$`)).waitFor();
  },

  "a game reports a match, and the item page shows it": async (r) => {
    await connect(r, "/developers");
    await r.page.getByLabel("Key name").fill("Liquen Arena");
    await r.page.getByRole("button", { name: "Create key" }).click();
    const key = (await r.page.getByRole("button", { name: /^tsk_/ }).innerText()).trim();
    const item = (await (await fetch(`${r.api}/v1/collections/arena-boards/items?limit=1&sort=id`)).json()).items[0];
    const report = async () => (await fetch(`${r.api}/v1/partners/matches`, { method: "POST", headers: { "x-api-key": key, "content-type": "application/json" }, body: JSON.stringify({ id: "e2e-1", game: "Backgammon", players: [{ address: item.owner, result: "win", items: [{ slug: item.slug, tokenId: item.id }] }] }) })).status;
    assert.equal(await report(), 403);
    await r.page.goto(`${r.base}/admin`);
    await r.page.getByRole("button", { name: "Partner keys" }).click();
    await r.page.getByRole("checkbox").first().check();
    await r.snap("admin-keys");
    await r.page.getByRole("button", { name: "Save", exact: true }).first().click();
    await r.page.getByText("Rights changed").waitFor();
    const matches = async () => (await (await fetch(`${r.api}/v1/items/${item.slug}/${item.id}/usage`)).json()).matches;
    const was = await matches();
    assert.equal(await report(), 201);
    assert.equal(await matches(), was + 1);
    await r.page.goto(`${r.base}/item/${item.slug}/${item.id}`);
    await r.page.getByText("In play").waitFor();
    await r.page.getByText("Provenance", { exact: true }).waitFor();
    await r.snap("game-item");
  },

  "make a quest, finish it, and wear its badge": async (r) => {
    await connect(r, "/admin");
    await r.page.getByRole("button", { name: "Quests", exact: true }).click();
    await r.page.getByLabel("Name", { exact: true }).fill("Art lover");
    await r.page.getByLabel("Badge", { exact: true }).fill("Patron");
    await r.page.getByLabel("Step 1").selectOption("hold");
    await r.page.getByLabel("Category").selectOption("art");
    await r.snap("admin-quests");
    await r.page.getByRole("button", { name: "Save quest" }).click();
    await r.page.getByText("Quest saved").waitFor();
    await r.page.goto(`${r.base}/quests`);
    await r.page.getByText("Hold an art item").first().waitFor();
    await r.snap("quests");
    await r.page.locator("section", { hasText: "Art lover" }).getByRole("button", { name: "Get the badge" }).click();
    await r.page.getByText("New badge: Patron").waitFor();
    await r.page.goto(`${r.base}/profile/${r.wallet}`);
    await r.page.getByRole("link", { name: "Patron" }).waitFor();
  },

  "an artist's page shows works, earnings and shows": async (r) => {
    await connect(r, "/settings");
    await r.page.getByLabel("Exhibitions, for artists").fill("Layers | Gallery One, Lisbon | 2025 | https://example.com/layers");
    await r.page.getByRole("button", { name: "Save profile" }).click();
    await r.page.getByText("Profile saved").waitFor();
    await r.page.goto(`${r.base}/profile/${r.wallet}`);
    await r.page.getByRole("button", { name: /^created/i }).click();
    await r.page.getByText("Gallery One, Lisbon").waitFor();
    const c = (await (await fetch(`${r.api}/v1/collections/chromatic-strata`)).json()).collection;
    await r.page.goto(`${r.base}/profile/${c.creatorAddr}`);
    await r.page.getByRole("button", { name: /^created/i }).click();
    await r.page.getByText("Creator earnings by month").waitFor();
    await r.snap("artist");
  },

  "write an article, publish it, and read it": async (r) => {
    await connect(r, "/admin");
    await r.page.getByRole("button", { name: "Journal" }).click();
    await r.page.getByRole("button", { name: "Write an article" }).click();
    await r.page.getByLabel("Title", { exact: true }).fill("Why we mint in editions");
    await r.page.getByLabel("Author").fill("The team");
    await r.page.getByLabel("Text", { exact: true }).fill("Some **bold** words, <img src=x onerror=alert(1)> and [a link](https://tezos.com) and [a trap](javascript:alert(1)).\n\n## Two parts\n\n- one\n- two\n\n/collection/glass-bodies");
    await r.page.getByRole("heading", { name: "Two parts" }).waitFor();
    await r.snap("admin-journal");
    await r.page.getByRole("button", { name: "Save draft" }).click();
    await r.page.getByText("Draft saved").waitFor();
    assert.equal((await fetch(`${r.base}/journal/why-we-mint-in-editions`)).status, 404);
    await r.page.getByRole("button", { name: "Why we mint in editions", exact: true }).click();
    await r.page.getByRole("button", { name: "Publish", exact: true }).click();
    await r.page.getByText("Published", { exact: true }).waitFor();
    await r.page.goto(`${r.base}/journal/why-we-mint-in-editions`);
    await r.page.getByRole("heading", { name: "Why we mint in editions" }).waitFor();
    assert.equal(await r.page.locator("article img[src='x']").count(), 0);
    assert.equal(await r.page.getByRole("link", { name: "a trap" }).count(), 0);
    assert.equal(await r.page.getByRole("link", { name: "a link" }).getAttribute("rel"), "noopener noreferrer");
    await r.page.goto(`${r.base}/journal/how-property-units-work`);
    await r.page.getByRole("heading", { name: "Two prices to compare" }).waitFor();
    await r.snap("article");
    await r.page.goto(`${r.base}/drops`);
    const ics = await fetch((await r.page.getByRole("link", { name: "Add the calendar of drops" }).getAttribute("href"))!);
    assert.match(await ics.text(), /BEGIN:VEVENT/);
  },

  "report an item, hide it, and show it again": async (r) => {
    const item = (await (await fetch(`${r.api}/v1/collections/azure-cove/items?limit=1&sort=id`)).json()).items[0];
    const url = `${r.base}/item/azure-cove/${item.id}`;
    await connect(r, `/item/azure-cove/${item.id}`);
    await r.page.getByRole("button", { name: "Report" }).click();
    await r.page.getByRole("button", { name: "Copyright claim" }).click();
    await r.page.getByLabel("Details").fill("This photo is mine.");
    await r.page.getByRole("button", { name: "Send", exact: true }).click();
    await r.page.getByText("Report sent").waitFor();

    await r.page.goto(`${r.base}/settings`);
    await r.page.getByText("Waiting for our team").waitFor();
    await r.page.getByRole("link", { name: "Open the admin page" }).click();
    await r.page.getByText("This photo is mine.").waitFor();
    await r.page.getByRole("button", { name: "Hide everywhere" }).click();
    await r.snap("admin-queue");
    await r.page.getByRole("button", { name: "Uphold" }).click();
    await r.page.getByText("Nothing is waiting").waitFor();
    assert.equal((await r.page.goto(url))?.status(), 404);

    await r.page.goto(`${r.base}/admin`);
    await r.page.getByRole("button", { name: "Act on something" }).click();
    await r.page.getByLabel(/^Link to an item/).fill(url);
    await r.page.getByLabel("Reason, for the log").fill("The claim was withdrawn");
    await r.page.getByRole("button", { name: "Show and sell again" }).click();
    await r.page.getByRole("button", { name: "Decisions" }).click();
    await r.page.getByText("The claim was withdrawn").waitFor();
    assert.equal((await fetch(`${r.api}/v1/items/azure-cove/${item.id}`)).status, 200);
  },

  "developer keys work, and are shown once": async (r) => {
    await connect(r, "/developers");
    await r.page.getByLabel("Key name").fill("Arena");
    await r.page.getByRole("button", { name: "Create key" }).click();
    const key = (await r.page.getByRole("button", { name: /^tsk_/ }).innerText()).trim();
    const use = async (k: string) => (await fetch(`${r.api}/v1/drops`, { headers: { "x-api-key": k } })).status;
    assert.equal(await use(key), 200);
    await r.page.reload();
    await r.page.getByText(key.slice(0, 10)).waitFor();
    assert.equal(await r.page.getByText(key).count(), 0);
    await r.page.getByRole("button", { name: "Revoke Arena" }).click();
    await r.page.getByText("Key revoked").waitFor();
    assert.equal(await use(key), 401);
  },
};
