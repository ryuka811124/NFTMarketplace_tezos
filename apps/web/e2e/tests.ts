import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { CONTRACTS, ON_CHAIN } from "./fixture";

export interface Run {
  page: Page;
  base: string;
  api: string;
  wallet: string;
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
  await page.getByText("Connected with Test wallet").waitFor();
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
    for (const path of ["/", "/explore", "/explore?view=items", `/collection/${ON_CHAIN}`, `/item/${ON_CHAIN}/2`, "/item/azure-cove/100", "/drops", "/create", "/profile"]) {
      const res = await page.goto(base + path);
      assert.equal(res?.status(), 200, path);
      await page.locator("main h1, main h2").first().waitFor();
    }
    assert.equal((await page.goto(`${base}/item/nope/1`))?.status(), 404);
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

  "mint from a drop": async (r) => {
    await connect(r, "/drops");
    await r.page.getByText("End-to-end drop").first().waitFor();
    await r.page.getByRole("button", { name: /^Mint 1/ }).first().click();
    await confirmed(r.page);
    assert.deepEqual(steps((await sent(r.page))[0]), [`mint@${CONTRACTS.drops}:1500000`]);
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
    if ((await me()) !== 200) {
      await r.page.getByRole("button", { name: /sign in/i }).first().click();
      await r.page.getByText("Signed in").first().waitFor();
    }
    assert.equal(await me(), 200);
  },
};
