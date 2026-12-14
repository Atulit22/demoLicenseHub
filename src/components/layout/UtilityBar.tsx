import Link from "next/link";
import { CircleHelp } from "lucide-react";
import { UtilityAccount } from "@/components/auth/AccountMenu";
import { CompareLink } from "@/components/compare/CompareCount";
import { WishlistLink } from "@/components/wishlist/WishlistCount";
import { mainNav, utilityNav } from "@/lib/site";
import { STORE_CURRENCY } from "@/lib/currency";

const item = "inline-flex items-center gap-1.5 py-1.5 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tb-orange";

/** Slim dark bar above the header: catalogue shortcuts on the left; lists, help, language/currency and account on the right. */
export function UtilityBar() {
  return (
    <nav aria-label="Utility" className="bg-dark-strip text-xs text-on-dark-muted">
      <div className="store-container flex h-8 items-center justify-between gap-4">
        <ul className="flex min-w-0 items-center gap-4">
          {mainNav.map((l) => (
            <li key={l.href} className={l.href === "/products" ? "" : "hidden sm:block"}>
              <Link href={l.href} className={item}>
                {l.label}
              </Link>
            </li>
          ))}
        </ul>
        <ul className="flex shrink-0 items-center gap-4">
          <li className="hidden md:block">
            <WishlistLink className={item} />
          </li>
          <li className="hidden md:block">
            <CompareLink className={item} />
          </li>
          {utilityNav.map((l) => (
            <li key={l.href} className="hidden sm:block">
              <Link href={l.href} className={item}>
                <CircleHelp className="size-3.5" aria-hidden /> {l.label}
              </Link>
            </li>
          ))}
          <li className="hidden sm:block" title={`Prices are shown in ${STORE_CURRENCY}, excluding VAT. Other languages and currencies are not available yet.`}>
            English · {STORE_CURRENCY}
          </li>
          <li>
            <UtilityAccount />
          </li>
        </ul>
      </div>
    </nav>
  );
}
