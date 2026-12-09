import type { Plugin } from "vite";

/** Import `.sql` files as text (Drizzle's generated migrations.js imports them), matching wrangler's Text rule. */
export function sqlText(): Plugin {
  return {
    name: "quollo:sql-text",
    enforce: "pre",
    transform(code, id) {
      if (!id.endsWith(".sql")) return;
      return { code: `export default ${JSON.stringify(code)};`, map: null };
    },
  };
}
