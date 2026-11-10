// The seller's public identity for the storefront footer. SERVER-ONLY. See src/lib/sellerDetails.ts for where the values come from.
//
// Cached like the catalogue (one shared read, never at build time): every successful admin write expires CATALOGUE_TAG, so a settings
// change shows on the next request. A database problem never breaks the page; the footer just leaves the details out.

import { cacheLife, cacheTag, io } from "next/cache";
import { getDb } from "@/server/db/prisma";
import { getBusinessSettings } from "@/server/repositories/business";
import { CATALOGUE_TAG } from "./catalogue";
import { publicSellerDetails, type SellerDetails } from "./sellerDetails";

export type { SellerDetails };

async function load(): Promise<SellerDetails> {
  try {
    return publicSellerDetails(await getBusinessSettings(getDb()));
  } catch {
    return publicSellerDetails(null);
  }
}

async function cachedLoad(): Promise<SellerDetails> {
  "use cache";
  cacheLife("minutes");
  cacheTag(CATALOGUE_TAG);
  return load();
}

export async function getSellerDetails(): Promise<SellerDetails> {
  if (!process.env.NEXT_RUNTIME) return load();
  await io();
  return cachedLoad();
}
