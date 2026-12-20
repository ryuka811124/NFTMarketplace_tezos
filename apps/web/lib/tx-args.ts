/** Replaces { $map: {...} } with the map type Taquito expects. */
export function toArgs(value: unknown, MichelsonMap: { fromLiteral(o: Record<string, unknown>): unknown }): unknown {
  if (Array.isArray(value)) return value.map((v) => toArgs(v, MichelsonMap));
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    if ("$map" in o) return MichelsonMap.fromLiteral(o.$map as Record<string, unknown>);
    return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, toArgs(v, MichelsonMap)]));
  }
  return value;
}
