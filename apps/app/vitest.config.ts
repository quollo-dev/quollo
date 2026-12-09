import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import agents from "agents/vite";
import { sqlText } from "./build/sql-text.ts";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    sqlText(),
    agents(),
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TEST_DIRECTORY_MIGRATIONS: await readD1Migrations(
            new URL("./directory-migrations", import.meta.url).pathname,
          ),
          DEV_LOGIN: "true",
          SESSION_SECRET: "test-secret",
          MCP_DEV_TOKEN: "test-mcp-token",
          MCP_DEV_USER: "agent",
        },
      },
    })),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["./test/setup.ts"],
  },
});
