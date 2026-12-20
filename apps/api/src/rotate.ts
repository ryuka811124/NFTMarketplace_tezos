// Re-encrypts what APP_SECRET protects, when it is replaced. Can be run again
// after a stop in the middle: what the new secret already opens is left alone.

import { eq, isNull } from "drizzle-orm";
import type { Db } from "./db/client";
import { documents, webhooks } from "./db/schema";
import type { Blobs } from "./media/blobs";
import type { Purpose, Secrets } from "./secret";

export interface Rotated {
  done: number;
  already: number;
  /** What neither secret opens, or whose file is gone. */
  lost: string[];
}

export async function rotateSecrets(db: Db, blobs: Blobs, old: Secrets, fresh: Secrets): Promise<Rotated> {
  const out: Rotated = { done: 0, already: 0, lost: [] };
  /** The same content under the new secret, or null if there is nothing to write. */
  const again = (purpose: Purpose, sealed: Buffer, name: string): Buffer | null => {
    try {
      fresh.open(purpose, sealed);
      out.already++;
      return null;
    } catch {
      // Still under the old secret.
    }
    try {
      const sealedAgain = fresh.seal(purpose, old.open(purpose, sealed));
      out.done++;
      return sealedAgain;
    } catch {
      out.lost.push(name);
      return null;
    }
  };
  for (const d of await db.select().from(documents).where(isNull(documents.removedAt))) {
    const sealed = await blobs.get(d.blob);
    if (!sealed) out.lost.push(`document ${d.id}`);
    const next = sealed && again("documents", sealed, `document ${d.id}`);
    if (next) await blobs.put(d.blob, next);
  }
  for (const w of await db.select().from(webhooks)) {
    const next = again("webhooks", Buffer.from(w.secret, "base64"), `webhook ${w.id}`);
    if (next) await db.update(webhooks).set({ secret: next.toString("base64") }).where(eq(webhooks.id, w.id));
  }
  return out;
}
