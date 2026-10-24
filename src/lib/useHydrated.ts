import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/**
 * False while this component is hydrating, true afterwards. Client-only values (the saved and compared
 * counts) must wait for it: a component inside a Suspense boundary can hydrate after the stores have
 * already changed, and would otherwise render a count the server HTML does not contain.
 */
export const useHydrated = (): boolean => useSyncExternalStore(subscribe, () => true, () => false);
