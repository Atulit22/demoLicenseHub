import assert from "node:assert/strict";
import { test } from "node:test";
import { validatePassword } from "./policy";

test("common passwords with digits or symbols appended are refused", () => {
  for (const bad of ["Password123456!", "qwerty1234567", "Welcome2026!!!!", "iloveyou123456", "Administrator1", "P@ssw0rd123456"]) assert.equal(validatePassword(bad).ok, false, bad);
});

test("runs along the keyboard, alphabet or digits, and short repeated units, are refused", () => {
  for (const bad of ["qwertyuiopasdf", "abcdefghijklmnop", "zyxwvutsrqponm", "012345678901234", "abcabcabcabc", "123123123123"]) assert.equal(validatePassword(bad).ok, false, bad);
});

test("passphrases and unrelated strings are still accepted", () => {
  for (const good of ["correct horse battery staple", "tangerine-lamp-92-orbit", "Hx7!mQ2#vLp9zRt", "my dog is called Biscuit"]) assert.equal(validatePassword(good).ok, true, good);
});
