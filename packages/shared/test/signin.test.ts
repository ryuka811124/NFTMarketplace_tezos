import { test } from "node:test";
import assert from "node:assert/strict";
import { micheline } from "../src/index";

test("a sign-in message encodes as a packed Micheline string", () => {
  assert.equal(micheline("abc"), "050100000003616263");
  // Length counts UTF-8 bytes, not characters.
  assert.equal(micheline("ꜩ"), "050100000003ea9ca9");
});
