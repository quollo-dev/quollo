import { Outlet, createRootRoute } from "@tanstack/react-router";
import { api } from "../api";
import { Toaster } from "../components/toast";
import { applyTheme } from "../lib/theme";

applyTheme();

export const Route = createRootRoute({
  beforeLoad: async () => ({ me: await api.me() }),
  component: () => (
    <>
      <Outlet />
      <Toaster />
    </>
  ),
  errorComponent: ({ error }) => (
    <div className="p-8 text-[13px] text-red-400">
      Something went wrong: {(error as Error).message}
    </div>
  ),
});
