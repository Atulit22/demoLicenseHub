import { config } from "dotenv";

// .env.local first (written by `npm run db:dev`; Next.js loads it too), then .env. Values already in the environment win.
config({ path: ".env.local", quiet: true });
config({ quiet: true });
import { defineConfig } from "prisma/config";

// DATABASE_URL is required by commands that connect (migrate deploy/dev, db seed). `prisma generate`
// and `migrate diff --from-empty` work offline, so a missing value must not break them; a connecting
// command without a URL fails with Prisma's own connection error rather than reaching a wrong database.
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: { url: process.env.DATABASE_URL ?? "" },
});
