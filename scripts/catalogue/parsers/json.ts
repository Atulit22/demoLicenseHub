import type { ParsedSource, RawRecord } from "../types.ts";

const isObj = (v: unknown): v is RawRecord => typeof v === "object" && v !== null && !Array.isArray(v);

/** Finds the product array: the root array, or the first (breadth-first) array of objects. */
export function findRecordArray(root: unknown): RawRecord[] | null {
  const queue: unknown[] = [root];
  while (queue.length) {
    const cur = queue.shift();
    if (Array.isArray(cur)) {
      if (cur.length && cur.every(isObj)) return cur as RawRecord[];
      queue.push(...cur);
    } else if (isObj(cur)) queue.push(...Object.values(cur));
  }
  return isObj(root) ? [root] : null;
}

export function parseJson(text: string, file: string): ParsedSource {
  const out: ParsedSource = { records: [], issues: [] };
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^﻿/, ""));
  } catch (e) {
    out.issues.push({ location: file, message: `invalid JSON: ${(e as Error).message}` });
    return out;
  }
  const records = findRecordArray(data);
  if (!records) out.issues.push({ location: file, message: "no array of product objects found" });
  else records.forEach((record, i) => out.records.push({ record, location: `${file}#${i}` }));
  return out;
}
