import { Search } from "lucide-react";

/**
 * Plain GET form: submitting goes to /products?q=… and works without JavaScript.
 * The whole control lights up on focus (border, soft ring, background) so search reads as the
 * marketplace's primary action.
 */
export function HeaderSearch({ id, placeholder = "Search software, licences and publishers..." }: { id: string; placeholder?: string }) {
  return (
    <form
      action="/products"
      method="get"
      role="search"
      className="group/search relative flex items-center overflow-hidden rounded-store-sm border-2 border-line-strong bg-surface transition-[border-color,box-shadow,background-color] duration-200 focus-within:border-primary focus-within:ring-4 focus-within:ring-primary/15 hover:border-tb-channel"
    >
      <label htmlFor={id} className="sr-only">
        Search software, publishers and products
      </label>
      <Search className="pointer-events-none ml-3.5 size-4 shrink-0 text-fg-subtle transition-colors group-focus-within/search:text-primary" aria-hidden />
      <input
        id={id}
        type="search"
        name="q"
        placeholder={placeholder}
        className="h-11 min-w-0 flex-1 bg-transparent px-3 text-sm placeholder:text-fg-subtle focus:outline-none"
      />
      <button
        type="submit"
        className="h-11 bg-action px-5 text-sm font-semibold text-on-action transition-colors hover:bg-action-hover active:translate-y-px"
      >
        Search
      </button>
    </form>
  );
}
