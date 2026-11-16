// The storefront's menu configuration: the administrator's version when one is saved (Admin > Menus), otherwise the built-in one.
// SERVER-ONLY. Cached like the seller details and the catalogue (one shared read, never at build time): every successful admin write expires
// CATALOGUE_TAG, so a saved menu shows on the next request. Any database problem falls back to the built-in menus: a header must never break a page.

import { cacheLife, cacheTag, io } from "next/cache";
import { getDb } from "@/server/db/prisma";
import { getEffectiveNavigation } from "@/server/repositories/navigation";
import { CATALOGUE_TAG } from "./catalogue";
import { PRIMARY_NAVIGATION, type NavItemConfig } from "./navigation.config";

async function load(): Promise<NavItemConfig[]> {
  try {
    return (await getEffectiveNavigation(getDb())).menus;
  } catch {
    return PRIMARY_NAVIGATION;
  }
}

async function cachedLoad(): Promise<NavItemConfig[]> {
  "use cache";
  cacheLife("minutes");
  cacheTag(CATALOGUE_TAG);
  return load();
}

export async function getNavigationConfig(): Promise<NavItemConfig[]> {
  if (!process.env.NEXT_RUNTIME) return PRIMARY_NAVIGATION; // tests and scripts: the built-in menus, no database
  await io();
  return cachedLoad();
}
