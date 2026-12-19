// Where files are kept: a folder for one server, or an S3-compatible bucket
// (AWS, R2, MinIO, Filebase) when S3_ENDPOINT is set.

import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { AwsClient } from "aws4fetch";
import type { Config } from "../config";

export interface Blobs {
  get(key: string): Promise<Buffer | null>;
  put(key: string, data: Buffer): Promise<void>;
  delete(key: string): Promise<void>;
}

/** Keys are made by this program, but check anyway: they become file names. */
const safe = (key: string) => {
  if (!/^[a-zA-Z0-9][\w-]*(\/[\w-]+(\.\w+)?)*$/.test(key)) throw new Error(`bad storage key: ${key}`);
  return key;
};

export function diskBlobs(dir: string): Blobs {
  return {
    async get(key) {
      return readFile(join(dir, safe(key))).catch((err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT") return null;
        throw err;
      });
    },
    async put(key, data) {
      const path = join(dir, safe(key));
      await mkdir(dirname(path), { recursive: true });
      // Write beside and rename, so a reader never sees half a file.
      const tmp = `${path}.${randomBytes(4).toString("hex")}`;
      await writeFile(tmp, data);
      await rename(tmp, path);
    },
    async delete(key) {
      await rm(join(dir, safe(key)), { force: true });
    },
  };
}

export function s3Blobs(c: { endpoint: string; bucket: string; region: string; accessKeyId: string; secretAccessKey: string }): Blobs {
  const aws = new AwsClient({ accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, region: c.region, service: "s3" });
  const url = (key: string) => `${c.endpoint.replace(/\/$/, "")}/${c.bucket}/${safe(key)}`;
  const check = async (res: Response, what: string) => {
    if (!res.ok) throw new Error(`storage ${what} failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
    return res;
  };
  return {
    async get(key) {
      const res = await aws.fetch(url(key));
      if (res.status === 404) return null;
      return Buffer.from(await (await check(res, "read")).arrayBuffer());
    },
    async put(key, data) {
      await check(await aws.fetch(url(key), { method: "PUT", body: new Uint8Array(data) }), "write");
    },
    async delete(key) {
      const res = await aws.fetch(url(key), { method: "DELETE" });
      if (res.status !== 404) await check(res, "delete");
    },
  };
}

export function openBlobs(config: Config): Blobs {
  const { S3_ENDPOINT, S3_BUCKET, S3_REGION, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY } = config;
  if (!S3_ENDPOINT) return diskBlobs(config.MEDIA_DIR);
  if (!S3_BUCKET || !S3_ACCESS_KEY_ID || !S3_SECRET_ACCESS_KEY) throw new Error("S3_ENDPOINT needs S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY");
  return s3Blobs({ endpoint: S3_ENDPOINT, bucket: S3_BUCKET, region: S3_REGION, accessKeyId: S3_ACCESS_KEY_ID, secretAccessKey: S3_SECRET_ACCESS_KEY });
}
