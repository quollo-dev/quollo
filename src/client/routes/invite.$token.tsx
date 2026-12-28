import { Link, createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { type InvitePreview, ROLE_LABEL } from "../../shared/model";
import { api } from "../api";
import { Shell } from "../components/shell";
import { Button } from "../components/ui";

export const Route = createFileRoute("/invite/$token")({
  beforeLoad: ({ context, location }) => {
    // Joining needs an account (a demo isn't one): sign in, then come back here.
    if (!context.me || context.me.demo)
      throw redirect({ to: "/", search: { next: location.href } });
  },
  loader: async ({ params }) => {
    let invite: InvitePreview;
    try {
      invite = await api.invite(params.token);
    } catch (e) {
      return { invite: null, error: (e as Error).message };
    }
    if (invite.memberOf) throw redirect({ to: "/$ws", params: { ws: invite.memberOf } });
    return { invite, error: null };
  },
  component: Join,
});

function Join() {
  const { invite, error } = Route.useLoaderData();
  const { token } = Route.useParams();
  const router = useRouter();
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const join = async () => {
    setBusy(true);
    setFailed(null);
    try {
      const { slug } = await api.acceptInvite(token);
      await router.navigate({ to: "/$ws", params: { ws: slug }, replace: true });
    } catch (e) {
      setFailed((e as Error).message);
      setBusy(false);
    }
  };

  if (!invite)
    return (
      <Shell>
        <p className="text-center text-[13px] text-muted">{error}</p>
        <Link to="/" className="text-center text-[13px] text-accent hover:underline">
          Go home
        </Link>
      </Shell>
    );
  return (
    <Shell>
      <div className="flex flex-col gap-1 text-center">
        <h1 className="text-[17px] font-semibold">Join {invite.name}</h1>
        <p className="text-[13px] text-muted">Your role will be {ROLE_LABEL[invite.role]}.</p>
      </div>
      <Button variant="primary" className="h-9" disabled={busy} onClick={() => void join()}>
        Join workspace
      </Button>
      {failed && <p className="text-center text-[13px] text-red-400">{failed}</p>}
    </Shell>
  );
}
