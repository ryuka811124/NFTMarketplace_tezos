// Shared by the browser (which asks the wallet to sign) and the API (which
// verifies), so both encode the sign-in challenge to exactly the same bytes.

/**
 * The bytes a Tezos wallet signs for a Micheline string (SigningType.MICHELINE):
 * 05 (packed data) 01 (string) <byte length, 4 bytes big-endian> <UTF-8 bytes>.
 */
export function micheline(message: string): string {
  const bytes = new TextEncoder().encode(message);
  let hex = "";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return `0501${bytes.length.toString(16).padStart(8, "0")}${hex}`;
}
