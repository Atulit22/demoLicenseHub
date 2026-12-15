import assert from "node:assert/strict";
import { test } from "node:test";
import { scrubMailError } from "./scrub";

test("connection URLs, AUTH exchanges, bearer tokens and key=value secrets are removed from provider errors", () => {
  const cases: [string, RegExp][] = [
    ["connect failed for smtps://apikey:SG.s3cr3tValue@smtp.example.com:465", /s3cr3tValue|apikey:/],
    ["535 5.7.8 AUTH PLAIN AGFwaWtleQBzM2NyM3Q=", /AGFwaWtleQ/],
    ["rejected: Bearer abcdEFGH12345678.token", /abcdEFGH12345678/],
    ["Invalid login password=hunter2 for user", /hunter2/],
  ];
  for (const [input, leak] of cases) assert.doesNotMatch(scrubMailError(input), leak, input);
});

test("ordinary diagnostics survive so the failure can still be understood", () => {
  assert.equal(scrubMailError("Error: connect ETIMEDOUT 203.0.113.9:465"), "Error: connect ETIMEDOUT 203.0.113.9:465");
  assert.match(scrubMailError("Invalid login: 535 5.7.8 Authentication credentials invalid"), /535 5\.7\.8/);
});
