// Values shared by the end-to-end tests, their wallet and their database.
// The addresses are hashes of a label: nothing is deployed there.

import { b58Encode, PrefixV2 } from "@taquito/utils";

/** A key anyone can compute. Never send anything to its address. */
export const TEST_KEY = b58Encode(new Uint8Array(32).fill(7), PrefixV2.Ed25519Seed);

export const CONTRACTS = {
  market: "KT1GrfgqorpJHiWnwR32vqx65LCUdgmZU27U",
  studio: "KT1E82zuYah1FMidvagr7YRFF7gb9YvFnvvP",
  game: "KT1Lpr2ofgH3nJA4fs7VtGUbacLuBmDamGzc",
  art: "KT1CGhwMaUb8iwL4v68F1m3BM8gBrB3aqom1",
  drops: "KT1M5QFtNV3cvgkxgEdiG5xe29Ef4HgU4KdK",
  registry: "KT1FKjCGGohWucDVX9A2nK5sVfjD8jogNZfj",
  rent: "KT1CsV3cQcXMAmsPuqUn4PxBVqhnz46Yy67K",
};

/** The demo collection that the tests treat as deployed. */
export const ON_CHAIN = "glass-bodies";
