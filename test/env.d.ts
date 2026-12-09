import type { D1Migration } from "@cloudflare/vitest-plugin";

declare global {
  namespace Cloudflare {
    interface Env {
      TEST_DIRECTORY_MIGRATIONS?: D1Migration[];
    }
  }
}
