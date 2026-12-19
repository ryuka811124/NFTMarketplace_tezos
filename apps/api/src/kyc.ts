// Investor checks. A provider looks at the person; we keep the outcome, and an
// operator key writes a flag to the on-chain registry, which the property
// token reads on every transfer.

import { createHmac, timingSafeEqual } from "node:crypto";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Config } from "./config";
import type { Db } from "./db/client";
import { allowlist, kycChecks } from "./db/schema";
import { enqueue, GiveUp } from "./jobs";
import { isBlocked } from "./moderation";
import { notify } from "./notify/notify";

const DAY = 86_400_000;

export type Provider = "persona" | "manual" | "demo";

/** "demo": no registry contract is set up, so the site only acts the check out. */
export const providerOf = (c: Config): Provider => (!c.REGISTRY_CONTRACT ? "demo" : c.PERSONA_API_KEY && c.PERSONA_TEMPLATE_ID && c.PERSONA_WEBHOOK_SECRET ? "persona" : "manual");

/** What the registry on the chain says, as copied by the indexer. */
export async function investorStatus(db: Db, address: string, now = new Date()) {
  const [r] = await db.select().from(allowlist).where(eq(allowlist.address, address));
  const verified = !!r && r.tier > 0 && !r.blocked && (!r.expiresAt || r.expiresAt > now);
  return { verified, tier: verified ? r.tier : 0, expiresAt: r?.expiresAt?.toISOString() ?? null };
}

export const lastCheck = async (db: Db, address: string) =>
  (await db.select().from(kycChecks).where(eq(kycChecks.address, address)).orderBy(desc(kycChecks.id)).limit(1))[0];

/* --------------------------------------------------------------- Persona */
// https://docs.withpersona.com/api-reference, read on 2026-12-20.

async function persona(config: Config, path: string, body: object) {
  const res = await fetch(`https://api.withpersona.com/api/v1/${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${config.PERSONA_API_KEY}`, "content-type": "application/json", "persona-version": "2023-01-05", "key-inflection": "kebab" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw Object.assign(new Error("The identity service did not answer. Try again in a moment."), { statusCode: 502 });
  return (await res.json()) as { data: { id: string }; meta: { "one-time-link"?: string } };
}

const personaLink = async (config: Config, inquiry: string) => (await persona(config, `inquiries/${inquiry}/generate-one-time-link`, {})).meta["one-time-link"]!;

/** Checks the Persona-Signature header: any of its sets may match, and none may be old. */
export function personaSigned(secret: string, header: string, body: Buffer, now = Date.now()): boolean {
  return header.split(" ").some((set) => {
    const part = Object.fromEntries(set.split(",").map((kv) => kv.split("=", 2) as [string, string]));
    if (!part.t || !part.v1 || Math.abs(now / 1000 - Number(part.t)) > 600) return false;
    const want = Buffer.from(createHmac("sha256", secret).update(`${part.t}.`).update(body).digest("hex"));
    const got = Buffer.from(part.v1);
    return want.length === got.length && timingSafeEqual(want, got);
  });
}

/** What a webhook decides, or null for events that decide nothing. */
export function personaDecision(event: unknown): { reference: string; approved: boolean; at: Date } | null {
  type E = { data?: { attributes?: { name?: string; "created-at"?: string; payload?: { data?: { id?: string } } } } };
  const a = (event as E).data?.attributes;
  const reference = a?.payload?.data?.id;
  if (!reference || (a?.name !== "inquiry.approved" && a?.name !== "inquiry.declined")) return null;
  return { reference, approved: a.name === "inquiry.approved", at: new Date(a["created-at"] ?? Date.now()) };
}

/* ---------------------------------------------------------------- Checks */

/** Open a check, or go on with the open one. Returns where the person has to go, if anywhere. */
export async function startCheck(db: Db, config: Config, address: string): Promise<{ url: string | null }> {
  const provider = providerOf(config);
  if (provider === "demo") throw Object.assign(new Error("Investor checks are not set up on this site."), { statusCode: 409 });
  const [open] = await db.select().from(kycChecks).where(and(eq(kycChecks.address, address), eq(kycChecks.status, "pending")));
  if (open) return { url: open.provider === "persona" && open.reference ? await personaLink(config, open.reference) : null };
  if (provider === "manual") {
    await db.insert(kycChecks).values({ address, provider }).onConflictDoNothing();
    await notify(db, config.ADMIN_ADDRESSES.map((a) => ({ address: a, topic: "account" as const, key: `kyc:${address}:${Date.now()}`, href: "/admin", title: "An investor asks to be verified", body: address })));
    return { url: null };
  }
  const { data } = await persona(config, "inquiries", {
    data: { attributes: { "inquiry-template-id": config.PERSONA_TEMPLATE_ID, "redirect-uri": `${config.SITE_URL}/settings` } },
    meta: { "auto-create-account": true, "auto-create-account-reference-id": address },
  });
  await db.insert(kycChecks).values({ address, provider, reference: data.id }).onConflictDoNothing();
  return { url: await personaLink(config, data.id) };
}

/** Record a decision. Blocked addresses are never approved. */
export async function decide(db: Db, config: Config, id: number, d: { approved: boolean; tier?: number; at?: Date }) {
  const at = d.at ?? new Date();
  const [check] = await db.select().from(kycChecks).where(eq(kycChecks.id, id));
  // Webhooks can arrive twice, or in the wrong order.
  if (!check || (check.decidedAt && check.decidedAt >= at)) return null;
  const approved = d.approved && !(await isBlocked(db, check.address));
  const [saved] = await db
    .update(kycChecks)
    .set({ status: approved ? "approved" : "rejected", tier: d.tier ?? check.tier, decidedAt: at, expiresAt: approved ? new Date(at.getTime() + config.KYC_VALID_DAYS * DAY) : null, opHash: null })
    .where(eq(kycChecks.id, id))
    .returning();
  const wasIn = (await investorStatus(db, check.address)).tier > 0;
  // A later "no" takes an earlier "yes" off the chain again.
  if (config.KYC_OPERATOR_KEY && (approved || wasIn)) await enqueue(db, [{ kind: "registry", key: `registry:${id}:${at.getTime()}`, payload: { id } }]);
  await notify(db, [{
    address: check.address,
    topic: "account",
    key: `kyc:${id}:${at.getTime()}`,
    href: "/settings",
    title: approved ? "You passed the investor check" : "You did not pass the investor check",
    body: approved ? "Your address is being added to the registry. After that you can hold property units." : "Contact us if you think this is a mistake.",
  }]);
  return saved;
}

/* -------------------------------------------------------------- Registry */

export type SendStatus = (batch: { address: string; tier: number; expiry: string | null }[]) => Promise<string>;

/** Signs and sends set_status with the operator key. */
export function registrySender(config: Config): SendStatus {
  return async (batch) => {
    const [{ TezosToolkit }, { InMemorySigner }, { workingRpc }] = await Promise.all([import("@taquito/taquito"), import("@taquito/signer"), import("./rpc")]);
    const tezos = new TezosToolkit(await workingRpc(config));
    tezos.setProvider({ signer: await InMemorySigner.fromSecretKey(config.KYC_OPERATOR_KEY!) });
    const registry = await tezos.contract.at(config.REGISTRY_CONTRACT!);
    const op = await registry.methodsObject.set_status(batch).send();
    await op.confirmation(1);
    if (op.status !== "applied") throw new Error(`set_status was ${op.status}`);
    return op.hash;
  };
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * The "registry" job: writes every decision that is waiting, in one operation.
 * One at a time, because two operations of one key in the same block collide.
 * Sending the same status twice does no harm.
 */
export function registryJob(db: Db, config: Config, send: SendStatus = registrySender(config)) {
  return ({ id }: { id: number }) => {
    const run = queue.then(async () => {
      if (!config.REGISTRY_CONTRACT || !config.KYC_OPERATOR_KEY) throw new GiveUp("the registry or its operator key is not set");
      const [asked] = await db.select().from(kycChecks).where(eq(kycChecks.id, id));
      if (!asked || asked.opHash) return;
      const waiting = await db
        .select()
        .from(kycChecks)
        .where(and(sql`${kycChecks.decidedAt} IS NOT NULL`, isNull(kycChecks.opHash), sql`${kycChecks.id} = (SELECT max(x.id) FROM kyc_checks x WHERE x.address = ${kycChecks.address})`))
        .limit(50);
      const batch = [];
      for (const c of waiting) {
        const ok = c.status === "approved" && c.expiresAt! > new Date() && !(await isBlocked(db, c.address));
        batch.push({ address: c.address, tier: ok ? c.tier : 0, expiry: ok ? c.expiresAt!.toISOString() : null });
      }
      if (!batch.length) return;
      const hash = await send(batch);
      for (const c of waiting) await db.update(kycChecks).set({ opHash: hash }).where(and(eq(kycChecks.id, c.id), eq(kycChecks.decidedAt, c.decidedAt!)));
    });
    queue = run.catch(() => {});
    return run;
  };
}

/** Tell investors two weeks before their check runs out. */
export async function remindInvestors(db: Db, now = new Date()) {
  const soon = await db.select().from(allowlist).where(and(sql`${allowlist.tier} > 0`, sql`${allowlist.expiresAt} BETWEEN ${now.toISOString()}::timestamptz AND ${new Date(now.getTime() + 14 * DAY).toISOString()}::timestamptz`));
  return notify(db, soon.map((a) => ({ address: a.address, topic: "account" as const, key: `kyc-ends:${a.expiresAt!.toISOString()}`, href: "/settings", title: "Your investor check runs out soon", body: `On ${a.expiresAt!.toISOString().slice(0, 10)}. Repeat it to go on receiving property units.` })));
}
