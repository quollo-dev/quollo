import { defineConfig } from "drizzle-kit";

export default defineConfig({
  out: "./src/worker/db/migrations",
  schema: "./src/worker/db/schema.ts",
  dialect: "sqlite",
  driver: "durable-sqlite",
});
