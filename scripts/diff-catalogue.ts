// Read-only review of what approving the staged catalogue would change.
//
//   node scripts/diff-catalogue.ts [--from data/catalogue/staging] [--to data/catalogue/approved] [--json]
//
// Exit code 1 when the staged catalogue cannot be approved as it stands.

import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { planApproval } from "./catalogue/approval.ts";
import { formatDiff } from "./catalogue/diff.ts";

function main(): number {
  const { values } = parseArgs({
    options: {
      from: { type: "string", default: "data/catalogue/staging" },
      to: { type: "string", default: "data/catalogue/approved" },
      json: { type: "boolean", default: false },
    },
  });
  const plan = planApproval(resolve(values.from as string), resolve(values.to as string));
  if (values.json) {
    console.log(JSON.stringify({ ok: plan.ok, errors: plan.errors, notApprovable: plan.notApprovable, diff: plan.diff }, null, 2));
    return plan.ok ? 0 : 1;
  }
  console.log(`Staged catalogue vs approved catalogue\n${formatDiff(plan.diff)}`);
  for (const n of plan.notApprovable) console.log(`  not approvable: ${n.product}: ${n.reasons.join(", ")}`);
  for (const e of plan.errors) console.log(`  ERROR ${e}`);
  return plan.ok ? 0 : 1;
}

process.exitCode = main();
