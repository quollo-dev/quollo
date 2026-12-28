import type { ReactNode } from "react";

/** The centered card with the mark on top: sign-in, picking a workspace, joining one. */
export function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-full items-center justify-center bg-panel p-6">
      <div className="flex w-full max-w-sm flex-col gap-5">
        {/* The mark's highlights are the paper showing through, so on dark it sits on a paper tile. */}
        <img
          src="/mark-light.svg"
          alt="quollo"
          className="mx-auto size-20 dark:rounded-2xl dark:bg-[#F5F3EF] dark:p-1.5"
        />
        {children}
      </div>
    </div>
  );
}
