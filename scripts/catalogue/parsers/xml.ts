import type { ParsedSource, RawRecord } from "../types.ts";
import { decodeEntities } from "../util.ts";

interface XNode {
  name: string;
  children: XNode[];
  text: string;
}

/** Small tolerant XML reader (feeds, RSS/Atom, Google Shopping). Attributes are ignored. */
export function parseXmlTree(xml: string): XNode {
  const root: XNode = { name: "#root", children: [], text: "" };
  const stack: XNode[] = [root];
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([A-Za-z_][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>|([^<]+)/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.text += m[1];
    else if (m[3]) {
      if (m[2]) {
        if (stack.length > 1) stack.pop();
      } else {
        const node: XNode = { name: m[3].replace(/^.*:/, ""), children: [], text: "" };
        top.children.push(node);
        if (!m[5]) stack.push(node);
      }
    } else if (m[6] !== undefined) top.text += decodeEntities(m[6]);
  }
  return root;
}

function toValue(n: XNode): unknown {
  if (!n.children.length) return n.text.trim();
  const obj: RawRecord = {};
  for (const c of n.children) {
    const v = toValue(c);
    const prev = obj[c.name];
    obj[c.name] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v];
  }
  return obj;
}

/** The repeated element that holds the products: the most frequent child-bearing element name. */
function findItems(root: XNode): XNode[] {
  let best: { depth: number; items: XNode[] } | null = null;
  const walk = (n: XNode, depth: number) => {
    const groups = new Map<string, XNode[]>();
    for (const c of n.children) if (c.children.length) groups.set(c.name, [...(groups.get(c.name) ?? []), c]);
    for (const items of groups.values()) {
      if (!best || items.length > best.items.length || (items.length === best.items.length && depth < best.depth)) best = { depth, items };
    }
    n.children.forEach((c) => walk(c, depth + 1));
  };
  walk(root, 0);
  return (best as { items: XNode[] } | null)?.items ?? [];
}

export function parseXml(text: string, file: string): ParsedSource {
  const out: ParsedSource = { records: [], issues: [] };
  const tree = parseXmlTree(text);
  if (!tree.children.length) {
    out.issues.push({ location: file, message: "no XML elements found" });
    return out;
  }
  const items = findItems(tree);
  if (!items.length) out.issues.push({ location: file, message: "no repeated product elements found" });
  items.forEach((n, i) => {
    const v = toValue(n);
    if (typeof v === "object" && v !== null) out.records.push({ record: v as RawRecord, location: `${file}#${i}` });
  });
  return out;
}
