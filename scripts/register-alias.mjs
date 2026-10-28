// Lets Node run the app's TypeScript modules directly (tests and catalogue scripts): resolves the
// "@/..." path alias from tsconfig and extension-less relative imports. Used via `node --import`.
import { register } from "node:module";

register("./alias-hooks.mjs", import.meta.url);
