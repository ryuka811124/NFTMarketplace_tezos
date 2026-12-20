import assert from "node:assert/strict";
import { test } from "node:test";
import { ACTIONS, lambdaOf, readLambda, type Micheline } from "../scripts/actions";

const KT = "KT1PWx2mnDueood7fEmfbBDKx1D9BAnnXitn";
const ME = "tz1VSUr8wwNhLAzempoch5d6hLRiTh8Cjcjb";
const pause = () => lambdaOf(KT, "set_paused", { prim: "bool" }, { prim: "True" });

test("a proposal reads back as the call it makes", () => {
  assert.deepEqual(readLambda(pause()), { to: KT, entrypoint: "set_paused", value: { prim: "True" } });
});

test("anything added to a proposal shows", () => {
  const extra: Micheline = { prim: "DROP" };
  assert.equal(readLambda([...pause(), extra]), null);
  // Same length, other instructions.
  for (let i = 0; i < 11; i++) if (i !== 2 && i !== 6) assert.equal(readLambda(pause().with(i, extra)), null, `instruction ${i}`);
  // Sending tez along.
  assert.equal(readLambda(pause().with(5, { prim: "PUSH", args: [{ prim: "mutez" }, { int: "5000000" }] })), null);
  assert.equal(readLambda({ prim: "Unit" }), null);
});

test("commands refuse what they do not understand", () => {
  const bad = (name: string, ...args: string[]) => assert.throws(() => ACTIONS[name].make(args), `${name} ${args}`);
  bad("fee", "1001");
  bad("fee", "1.5");
  bad("allow-collection", "KT1nope", "per-token");
  bad("allow-collection", KT);
  bad("allow-collection", KT, ME, "2501");
  bad("kyc-operator", ME, "yes");
  bad("signers", ME, "2");
  bad("signers", ME, "0");
  const drop = [KT, "1", "100", "2.5", "3", "2027-01-15T18:00Z", ME];
  assert.equal((ACTIONS.drop.make(drop).args as { config: { price: number } }).config.price, 2_500_000);
  bad("drop", ...drop.with(3, "2.1234567"));
  bad("drop", ...drop.with(5, "2027-01-15 18:00"));
  bad("drop", ...drop, "2027-02-15T18:00Z");
  bad("drop", ...drop, "guard=edsk3nope");
});
