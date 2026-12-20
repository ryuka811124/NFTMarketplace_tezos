// One secret (APP_SECRET), from which a separate key is derived for each use.

import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Config } from "./config";

export type Purpose = "unsubscribe" | "webhooks" | "documents" | "document-links" | "kyc" | "permits";

export interface Secrets {
  /** Encrypt and authenticate. */
  seal(purpose: Purpose, data: Buffer): Buffer;
  /** Undo seal. Throws if the data was changed or sealed for something else. */
  open(purpose: Purpose, sealed: Buffer): Buffer;
  /** A signature for a link. */
  sign(purpose: Purpose, text: string): string;
  verify(purpose: Purpose, text: string, signature: string): boolean;
}

/** Compare without telling, by the time it takes, how much was right. */
export const sameText = (a: string, b: string) => {
  const [x, y] = [a, b].map((s) => createHash("sha256").update(s).digest());
  return timingSafeEqual(x, y);
};

export function secretsFrom(master: string): Secrets {
  if (master.length < 32) throw new Error("APP_SECRET must have at least 32 characters. Make one with: openssl rand -base64 32");
  const key = (p: Purpose) => Buffer.from(hkdfSync("sha256", master, "terrastra", p, 32));
  const sign = (p: Purpose, text: string) => createHmac("sha256", key(p)).update(text).digest("base64url");
  return {
    seal(p, data) {
      const iv = randomBytes(12);
      const c = createCipheriv("aes-256-gcm", key(p), iv);
      const body = Buffer.concat([c.update(data), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), body]);
    },
    open(p, sealed) {
      const d = createDecipheriv("aes-256-gcm", key(p), sealed.subarray(0, 12));
      d.setAuthTag(sealed.subarray(12, 28));
      return Buffer.concat([d.update(sealed.subarray(28)), d.final()]);
    },
    sign,
    verify(p, text, signature) {
      const want = Buffer.from(sign(p, text));
      const got = Buffer.from(signature);
      return want.length === got.length && timingSafeEqual(want, got);
    },
  };
}

/** In development a secret is made once and kept beside the database. */
export function openSecrets(config: Config, file = ".data/secret"): Secrets {
  if (config.APP_SECRET) return secretsFrom(config.APP_SECRET);
  if (config.NODE_ENV === "production") throw new Error("Set APP_SECRET. Make one with: openssl rand -base64 32");
  if (config.NODE_ENV === "test") return secretsFrom("a secret that is only for the tests, 32+");
  if (!existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, randomBytes(32).toString("base64"));
    chmodSync(file, 0o600);
  }
  return secretsFrom(readFileSync(file, "utf8").trim());
}
