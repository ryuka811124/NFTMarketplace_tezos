// Sign-in with a Tezos wallet.
//
// 1. The client asks for a challenge for its address (POST /v1/auth/nonce).
// 2. The wallet signs the challenge as a Micheline string (Beacon/octez.connect
//    SigningType.MICHELINE), so wallets show it as readable text.
// 3. The server checks that the public key belongs to the address and that the
//    signature is valid, spends the nonce, and opens a session cookie.

import { createHash, randomBytes } from "node:crypto";
import { getPkhfromPk, stringToBytes, verifySignature } from "@taquito/utils";

export const NONCE_TTL_MS = 10 * 60_000;
export const SESSION_TTL_MS = 30 * 24 * 3_600_000;
export const SESSION_COOKIE = "terrastra_session";

export function newNonce() {
  return randomBytes(16).toString("hex");
}

export function newSessionToken() {
  return randomBytes(32).toString("base64url");
}

export function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * The text the wallet shows. One printable line: Micheline strings allow no
 * line breaks, and the "Tezos Signed Message:" prefix is the convention wallets
 * use to display a payload as plain text.
 */
export function signInMessage(p: { domain: string; address: string; nonce: string; issuedAt: Date; expiresAt: Date; network: string }) {
  return (
    `Tezos Signed Message: ${p.domain} ${p.issuedAt.toISOString()} ` +
    `Sign in to Terrastra with ${p.address} on ${p.network}. ` +
    `Nonce: ${p.nonce}. Expires: ${p.expiresAt.toISOString()}.`
  );
}

/** The bytes a wallet signs for a Micheline string: 05 01 <length:4 bytes> <utf8>. */
export function micheline(message: string) {
  const hex = stringToBytes(message);
  const length = (hex.length / 2).toString(16).padStart(8, "0");
  return `0501${length}${hex}`;
}

export type VerifyResult = { ok: true } | { ok: false; reason: string };

export function verifySignIn(p: { address: string; publicKey: string; signature: string; message: string }): VerifyResult {
  let owner: string;
  try {
    owner = getPkhfromPk(p.publicKey);
  } catch {
    return { ok: false, reason: "invalid public key" };
  }
  if (owner !== p.address) return { ok: false, reason: "public key does not match the address" };
  try {
    return verifySignature(micheline(p.message), p.publicKey, p.signature) ? { ok: true } : { ok: false, reason: "bad signature" };
  } catch {
    return { ok: false, reason: "bad signature" };
  }
}
