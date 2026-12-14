import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCustomerPhone } from "./consent";

const parse = (v: unknown) => {
  const errors: string[] = [];
  return { value: parseCustomerPhone(v, errors), errors };
};

test("a phone number is optional for the API: absent or blank means none", () => {
  for (const v of [undefined, null, "", "   "]) assert.deepEqual(parse(v), { value: null, errors: [] });
});

test("international and local formats are accepted and trimmed", () => {
  for (const v of ["+971 50 123 4567", "0501234567", "(04) 555-1234", "+44.20.7946.0958", " +1 415 555 0100 "]) {
    const r = parse(v);
    assert.deepEqual(r.errors, [], v);
    assert.equal(r.value, v.trim());
  }
});

test("anything that is not a phone number is refused", () => {
  for (const v of ["abc", "12345", "+".repeat(3), "1".repeat(21), "050 123 4567 ext 9", "<script>1</script>", "0501234567\nBcc: x@y.z", 12345678, {}]) {
    const r = parse(v);
    assert.equal(r.value, null, String(v));
    assert.equal(r.errors.length, 1, String(v));
  }
});
