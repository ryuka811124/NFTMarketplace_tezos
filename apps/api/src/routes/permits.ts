// Permits to mint from guarded drops: a puzzle first, then the permit.

import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAccount } from "./account";
import type { Db } from "../db/client";
import { givePermit, newPuzzle, PUZZLE, type Guard } from "../permits";
import type { Secrets } from "../secret";

export function permitRoutes(app: FastifyInstance, db: Db, guard: Guard | null, secrets: Secrets) {
  const limited = { preHandler: requireAccount, config: { rateLimit: { max: 10, timeWindow: "1 minute" } } };
  const slug = z.object({ slug: z.string().max(100) });

  app.post("/v1/drops/:slug/puzzle", limited, async (req) => newPuzzle(secrets, slug.parse(req.params).slug, req.account!));

  app.post("/v1/drops/:slug/permit", limited, async (req, reply) => {
    if (!guard) return reply.code(503).send({ error: "This site cannot give permits at the moment." });
    const { puzzle, answers } = z.object({ puzzle: z.string().max(300), answers: z.array(z.number().int().min(0)).length(PUZZLE.count) }).parse(req.body);
    return givePermit(db, guard, secrets, { drop: slug.parse(req.params).slug, buyer: req.account!, ip: req.ip, puzzle, answers });
  });
}
