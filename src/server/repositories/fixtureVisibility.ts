// Integration-test fixtures (src/server/testing/fixtures.ts) must never reach the public storefront.
//
// They are marked three ways: variants carry sourceName "TEST FIXTURE ONLY", and the fixture category and publisher have fixed slugs. Inside the Next
// runtime (the running site, in development and in production) the storefront hides all three. Outside it (node --test, which injects its own throw-away
// database) they stay visible, because the tests read them back through the same repository. Tests that cover the hiding switch it on with
// setHideTestFixtures(true).

export const TEST_FIXTURE_SOURCE = "TEST FIXTURE ONLY";
export const TEST_FIXTURE_CATEGORY_SLUG = "test-category";
export const TEST_FIXTURE_PUBLISHER_SLUG = "test-publisher";

let forced: boolean | null = null;

/** Test seam: true/false overrides the runtime check; null restores it. */
export function setHideTestFixtures(value: boolean | null): void {
  forced = value;
}

export const hideTestFixtures = (): boolean => forced ?? Boolean(process.env.NEXT_RUNTIME);
