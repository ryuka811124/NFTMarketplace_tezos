import assert from "node:assert/strict";
import { after, test } from "node:test";
import { documents, webhooks } from "../src/db/schema";
import { rotateSecrets } from "../src/rotate";
import { secretsFrom } from "../src/secret";
import { testApp } from "./helpers";

const t = await testApp();
after(() => t.close());

test("a new secret opens everything, the old one nothing, and a second run changes nothing", async () => {
  const { db } = t.database;
  const [old, fresh, other] = ["old", "new", "other"].map((s) => secretsFrom(`${s} secret, at least 32 characters long`));
  const doc = (n: number) => ({ slug: "azure-cove", kind: "report" as const, title: `Doc ${n}`, access: "holders" as const, mime: "application/pdf", bytes: 4, sha256: "0".repeat(64), blob: `documents/d${n}`, by: "tz1" });
  await db.insert(documents).values([1, 2, 3].map(doc));
  await t.blobs.put("documents/d1", old.seal("documents", Buffer.from("one!")));
  await t.blobs.put("documents/d2", other.seal("documents", Buffer.from("two!")));
  await db.insert(webhooks).values({ address: "tz1", url: "https://example.com", events: ["sale"], secret: old.seal("webhooks", Buffer.from("hook")).toString("base64") });

  const ids = (await db.select().from(documents)).filter((d) => d.blob !== "documents/d1").map((d) => `document ${d.id}`);
  const first = await rotateSecrets(db, t.blobs, old, fresh);
  assert.equal(first.done, 2);
  assert.deepEqual(first.lost.sort(), ids.sort(), "one sealed with an unknown secret, one without a file");
  const sealed = (await t.blobs.get("documents/d1"))!;
  assert.equal(fresh.open("documents", sealed).toString(), "one!");
  assert.throws(() => old.open("documents", sealed));
  const [hook] = await db.select().from(webhooks);
  assert.equal(fresh.open("webhooks", Buffer.from(hook.secret, "base64")).toString(), "hook");
  const second = await rotateSecrets(db, t.blobs, old, fresh);
  assert.equal(second.done, 0);
  assert.equal(second.already, 2);
});
