// Keeps files on IPFS with more than one provider.
//
// "pinata" and "node" (our own Kubo node) take the file itself. "service" is
// any provider of the standard IPFS Pinning Service API, such as Filebase: it
// is given the CID and fetches the file from the others.

import type { Config } from "../config";
import { cidOf } from "./cid";

export type Provider = "pinata" | "node" | "service";
export interface Pin {
  provider: Provider;
  status: "pinned" | "queued" | "failed";
  /** The service's own id for the request, to ask about it later. */
  request?: string;
  error?: string;
}

const TIMEOUT = 120_000;
async function json<T>(res: Response): Promise<T> {
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 200)}`);
  return JSON.parse(text) as T;
}

export interface Pinner {
  providers: Provider[];
  /** True when a file can be put on IPFS at all. */
  ready: boolean;
  pin(provider: Provider, cid: string, name: string, data: Buffer): Promise<Pin>;
  /** The present state of a request that was queued at the pinning service. */
  check(pin: Pin): Promise<Pin>;
}

export function openPinner(config: Config): Pinner {
  const { PINATA_JWT, IPFS_API_URL, PINNING_SERVICE_URL, PINNING_SERVICE_TOKEN } = config;
  const providers: Provider[] = [];
  if (PINATA_JWT) providers.push("pinata");
  if (IPFS_API_URL) providers.push("node");
  const ready = providers.length > 0;
  // A service that only fetches by CID is no use until someone serves the file.
  if (ready && PINNING_SERVICE_TOKEN) providers.push("service");

  const form = (data: Buffer, name: string) => {
    const f = new FormData();
    f.append("file", new Blob([new Uint8Array(data)]), name);
    return f;
  };
  const service = { authorization: `Bearer ${PINNING_SERVICE_TOKEN}`, "content-type": "application/json" };
  const state = (s: string): Pin["status"] => (s === "pinned" ? "pinned" : s === "failed" ? "failed" : "queued");

  const send: Record<Provider, (cid: string, name: string, data: Buffer) => Promise<Pin>> = {
    async pinata(cid, name, data) {
      const body = form(data, name);
      body.append("network", "public");
      body.append("name", name);
      body.append("cid_version", "v1");
      const r = await json<{ data: { cid: string } }>(
        await fetch("https://uploads.pinata.cloud/v3/files", { method: "POST", headers: { authorization: `Bearer ${PINATA_JWT}` }, body, signal: AbortSignal.timeout(TIMEOUT) }),
      );
      return same(cid, r.data.cid, "pinata");
    },
    async node(cid, name, data) {
      const q = "cid-version=1&raw-leaves=true&chunker=size-262144&pin=true&quieter=true";
      const r = await json<{ Hash: string }>(await fetch(`${IPFS_API_URL}/api/v0/add?${q}`, { method: "POST", body: form(data, name), signal: AbortSignal.timeout(TIMEOUT) }));
      return same(cid, r.Hash, "node");
    },
    async service(cid, name) {
      const r = await json<{ requestid: string; status: string }>(
        await fetch(`${PINNING_SERVICE_URL}/pins`, { method: "POST", headers: service, body: JSON.stringify({ cid, name }), signal: AbortSignal.timeout(TIMEOUT) }),
      );
      return { provider: "service", status: state(r.status), request: r.requestid };
    },
  };
  /** A provider that names the file differently has not stored what we link to. */
  const same = (want: string, got: string, provider: Provider): Pin => {
    if (want !== got) throw new Error(`${provider} stored the file as ${got}, not ${want}`);
    return { provider, status: "pinned" };
  };

  return {
    providers,
    ready,
    async pin(provider, cid, name, data) {
      if (cidOf(data) !== cid) return { provider, status: "failed", error: "the stored copy is damaged" };
      return send[provider](cid, name.slice(0, 200), data).catch((err: Error) => ({ provider, status: "failed" as const, error: err.message.slice(0, 300) }));
    },
    async check(pin) {
      if (pin.provider !== "service" || !pin.request) return pin;
      try {
        const r = await json<{ status: string }>(await fetch(`${PINNING_SERVICE_URL}/pins/${encodeURIComponent(pin.request)}`, { headers: service, signal: AbortSignal.timeout(TIMEOUT) }));
        return { ...pin, status: state(r.status) };
      } catch {
        return pin; // ask again later
      }
    },
  };
}
