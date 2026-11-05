import { existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const HAS_EXT = /\.[cm]?[jt]sx?$|\.json$/;

function probe(base) {
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

export async function resolve(specifier, context, nextResolve) {
  const parent = context.parentURL;
  let file = null;
  if (specifier.startsWith("@/")) file = probe(join(SRC, specifier.slice(2)));
  else if ((specifier.startsWith("./") || specifier.startsWith("../")) && parent?.startsWith("file:") && !parent.includes("node_modules") && !HAS_EXT.test(specifier)) {
    file = probe(join(dirname(fileURLToPath(parent)), specifier));
  }
  if (!file && /^next\/[a-z-]+$/.test(specifier)) {
    // `next` ships "next/cache.js" etc. without an exports map; Next's bundler resolves the bare name, plain Node ESM does not.
    try {
      return await nextResolve(specifier, context);
    } catch {
      return nextResolve(`${specifier}.js`, context);
    }
  }
  return nextResolve(file ? pathToFileURL(file).href : specifier, context);
}
