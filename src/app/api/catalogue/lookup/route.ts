import { getProductsByIds } from "@/lib/catalogue";

// GET /api/catalogue/lookup?ids=a,b,c -> { products: ProductView[] }
// The browser keeps only product ids (basket, wishlist, compare). This resolves them to the card
// data those lists need, so the client never receives the whole catalogue.

const MAX_IDS = 100;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;

export async function GET(request: Request) {
  const raw = new URL(request.url).searchParams.get("ids") ?? "";
  const ids = [...new Set(raw.split(",").map((s) => s.trim()).filter(Boolean))];
  if (ids.length > MAX_IDS || ids.some((id) => !ID_RE.test(id))) {
    return Response.json({ error: `ids must be at most ${MAX_IDS} valid product ids` }, { status: 400 });
  }
  const products = ids.length ? await getProductsByIds(ids) : [];
  return Response.json({ products }, { headers: { "Cache-Control": "public, max-age=60, stale-while-revalidate=300" } });
}
