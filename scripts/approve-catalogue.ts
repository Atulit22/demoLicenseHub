// Human-reviewed approval: folds the staged catalogue into the approved catalogue that the storefront serves.
//
//   node scripts/approve-catalogue.ts [--from data/catalogue/staging] [--to data/catalogue/approved]
//                                     [--remove id,id] [--yes]
//
// Without --yes it only shows what would change. Products missing from the source are KEPT; take a
// product out explicitly with --remove <id>. Nothing is written if validation or the merged-catalogue
// check fails.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { planApproval } from "./catalogue/approval.ts";
import { formatDiff } from "./catalogue/diff.ts";

function main(): number {
  const { values } = parseArgs({
    options: {
      from: { type: "string", default: "data/catalogue/staging" },
      to: { type: "string", default: "data/catalogue/approved" },
      remove: { type: "string" },
      yes: { type: "boolean", default: false },
    },
  });
  const to = resolve(values.to as string);
  const remove = values.remove ? values.remove.split(",").map((s) => s.trim()).filter(Boolean) : [];
  const plan = planApproval(resolve(values.from as string), to, remove);

  console.log(`Approval plan\n${formatDiff(plan.diff)}`);
  if (plan.removed.length) console.log(`  to remove                 ${plan.removed.length}: ${plan.removed.join(", ")}`);
  for (const n of plan.notApprovable) console.log(`  not approvable (left out): ${n.product}: ${n.reasons.join(", ")}`);
  for (const e of plan.errors) console.log(`  ERROR ${e}`);
  if (!plan.ok || !plan.next) {
    console.log("\nNot approved: fix the errors above.");
    return 1;
  }
  if (!values.yes) {
    console.log("\nDry run: nothing written. Re-run with --yes to approve.");
    return 0;
  }

  mkdirSync(join(to, "history"), { recursive: true });
  const write = (name: string, data: unknown) => writeFileSync(join(to, name), JSON.stringify(data, null, 2) + "\n");
  write("products.json", plan.next.products);
  write("categories.json", plan.next.categories);
  write("publishers.json", plan.next.publishers);
  write("slug-map.json", plan.next.slugMap);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  writeFileSync(join(to, "history", `${stamp}.diff.json`), JSON.stringify({ approvedAt: new Date().toISOString(), removed: plan.removed, ...plan.diff }, null, 2) + "\n");
  console.log(`\nApproved: ${plan.next.products.length} products written to ${to}`);
  return 0;
}

process.exitCode = main();
