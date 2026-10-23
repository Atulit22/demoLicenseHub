import { Search } from "lucide-react";

/**
 * Plain GET form: submitting goes to /products?q=… and works without JavaScript.
 * The whole control lights up on focus (border, soft ring, background) so search reads as the
 * marketplace's primary action.
 */
export function HeaderSearch({ id }: { id: string }) {
  return (
    <form
      action="/products"
      method="get"
      role="search"
      className="group/search relative flex items-center rounded-store-sm border border-line-strong bg-bg transition-[border-color,box-shadow,background-color] duration-200 focus-within:border-primary focus-within:bg-surface focus-within:ring-4 focus-within:ring-primary/15 hover:border-fg-subtle"
    >
      <label htmlFor={id} className="sr-only">
        Search software, publishers and products
      </label>
      <Search className="pointer-events-none ml-3.5 size-4 shrink-0 text-fg-subtle transition-colors group-focus-within/search:text-primary" aria-hidden />
      <input
        id={id}
        type="search"
        name="q"
        placeholder="Search the catalogue"
        className="h-11 min-w-0 flex-1 bg-transparent px-3 text-sm placeholder:text-fg-subtle focus:outline-none"
      />
      <button
        type="submit"
        className="m-1 h-9 rounded-store-sm bg-primary px-4 text-sm lg:px-3 xl:px-4 font-medium text-on-primary transition-colors hover:bg-primary-hover active:translate-y-px"
      >
        Search
      </button>
    </form>
  );
}
