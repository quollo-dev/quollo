import { useRouter } from "@tanstack/react-router";
import { ChevronDown, Link2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEFAULT_INVITE_HOURS,
  INVITE_HOURS,
  type Invite,
  type InviteHours,
  type MemberWithRole,
  ROLES,
  ROLE_LABEL,
  type Role,
} from "../../../shared/model";
import { api } from "../../api";
import { useWorkspace } from "../../sync/use-workspace";
import { ConfirmDialog } from "../confirm";
import { Menu } from "../menu";
import { toast } from "../toast";
import { Avatar, Button, CopyButton, timeLeft } from "../ui";
import { Note, Row, Section, attempt } from "./section";

const HOURS_LABEL: Record<InviteHours, string> = { 1: "1 hour", 12: "12 hours", 168: "7 days" };

const inviteUrl = (token: string) => `${window.location.origin}/invite/${token}`;

export function MembersSection() {
  const { sync, workspace, me } = useWorkspace();
  const router = useRouter();
  const isAdmin = workspace.role === "admin";
  const id = workspace.workspaceId;
  const [data, setData] = useState<{ members: MemberWithRole[]; invites: Invite[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<MemberWithRole | null>(null);

  const loads = useRef({ asked: 0, shown: 0 });
  const load = useCallback(() => {
    // Loads can overlap: an answer older than the one shown is dropped, or it could undo a change.
    const n = ++loads.current.asked;
    const show = (answer: { members: MemberWithRole[]; invites: Invite[] }) => {
      if (n < loads.current.shown) return;
      loads.current.shown = n;
      setData(answer);
    };
    return api.members(id).then(show, (e: Error) => setError(e.message));
  }, [id]);
  useEffect(() => {
    void load();
    // Roles live in the directory, not the live workspace: ask again when someone joins or leaves.
    const live = sync.members.subscribeChanges(() => void load());
    // Nothing announces a role or link another admin changed: ask again on coming back to the page.
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      live.unsubscribe();
      window.removeEventListener("focus", onFocus);
    };
  }, [load, sync]);

  const setRole = async (member: MemberWithRole, role: Role) => {
    if (role === member.role) return;
    const endsLinks = member.role === "admin" && !!data?.invites.length;
    if ((await attempt(() => api.setRole(id, member.id, role))) && endsLinks)
      toast("Open invite links stopped working, since an admin could have kept one");
    await (member.id === me.id ? router.invalidate() : load());
  };

  const remove = async (member: MemberWithRole) => {
    const removed = await attempt(() => api.removeMember(id, member.id));
    if (removed && member.id === me.id) {
      await router.navigate({ to: "/", search: { pick: true } });
      return;
    }
    if (removed) toast(`Removed ${member.name}`);
    // After a failure too: they may be gone already.
    await load();
  };

  return (
    <Section title="Members">
      {!data && <Note>{error ?? "Loading…"}</Note>}
      {data?.members.map((m) => (
        <Row key={m.id}>
          <Avatar name={m.name} size={22} />
          <span className="min-w-0 flex-1 truncate">
            {m.name}
            {m.id === me.id && <span className="text-faint"> (you)</span>}
          </span>
          {isAdmin ? (
            <>
              <RoleMenu value={m.role} onChange={(role) => void setRole(m, role)} />
              <button
                type="button"
                title={m.id === me.id ? "Leave workspace" : `Remove ${m.name}`}
                aria-label={m.id === me.id ? "Leave workspace" : `Remove ${m.name}`}
                onClick={() => setRemoving(m)}
                className="shrink-0 rounded p-1.5 text-faint max-md:-mr-1.5 max-md:p-2.5 hover:bg-hover hover:text-red-500"
              >
                <X className="size-3.5" />
              </button>
            </>
          ) : (
            <span className="text-[12px] text-muted">{ROLE_LABEL[m.role]}</span>
          )}
        </Row>
      ))}
      {isAdmin && data && <Invites id={id} invites={data.invites} reload={load} />}
      {removing && (
        <ConfirmDialog
          title={removing.id === me.id ? `Leave ${workspace.name}?` : `Remove ${removing.name}?`}
          body={
            removing.id === me.id
              ? "You lose access right away. Your issues and comments stay. Open invite links stop working too."
              : "They lose access right away. Their issues and comments stay. Open invite links stop working too, so they can't use one to come back."
          }
          confirmLabel={removing.id === me.id ? "Leave" : "Remove"}
          onConfirm={() => remove(removing)}
          onClose={() => setRemoving(null)}
        />
      )}
    </Section>
  );
}

function Invites(props: { id: string; invites: Invite[]; reload: () => Promise<unknown> }) {
  const [role, setRole] = useState<Role>("user");
  const [hours, setHours] = useState<InviteHours>(DEFAULT_INVITE_HOURS);
  const [busy, setBusy] = useState(false);

  // Moves on while the page is open, so a link that expires meanwhile leaves the list.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const working = props.invites.filter((i) => i.expiresAt > now);

  const create = async () => {
    setBusy(true);
    await attempt(async () => {
      const { token } = await api.createInvite(props.id, role, hours);
      // Browsers may refuse the clipboard this long after the click; the link has a copy button.
      const copied = await navigator.clipboard.writeText(inviteUrl(token)).then(
        () => true,
        () => false,
      );
      toast(copied ? "Invite link copied" : "Invite link created");
      await props.reload();
    });
    setBusy(false);
  };

  return (
    <>
      {working.map((i) => (
        <Row key={i.token}>
          <span className="flex size-[22px] shrink-0 items-center justify-center text-faint">
            <Link2 className="size-4" />
          </span>
          <span className="min-w-0 flex-1 truncate text-muted max-md:whitespace-normal">
            Invite link · joins as {ROLE_LABEL[i.role]} · {timeLeft(i.expiresAt, now)} left
          </span>
          <CopyButton value={inviteUrl(i.token)} title="Copy invite link" />
          <button
            type="button"
            title="Revoke invite link"
            aria-label="Revoke invite link"
            onClick={async () => {
              await attempt(() => api.revokeInvite(props.id, i.token));
              await props.reload();
            }}
            className="shrink-0 rounded p-1.5 text-faint max-md:-mr-1.5 max-md:p-2.5 hover:bg-hover hover:text-red-500"
          >
            <X className="size-3.5" />
          </button>
        </Row>
      ))}
      <Row className="max-md:flex-wrap max-md:gap-y-1 max-md:py-2.5">
        <span className="min-w-0 flex-1 text-muted max-md:basis-full">
          Invite people with a link
        </span>
        <RoleMenu value={role} onChange={setRole} />
        <Menu<InviteHours>
          placeholder="Expires after…"
          align="end"
          value={hours}
          onSelect={setHours}
          items={INVITE_HOURS.map((h) => ({ value: h, label: HOURS_LABEL[h] }))}
          trigger={(open) => (
            <Picker title="Expires after" label={HOURS_LABEL[hours]} open={open} />
          )}
        />
        <Button
          size="sm"
          variant="primary"
          className="max-md:ml-auto"
          disabled={busy}
          onClick={() => void create()}
        >
          Create link
        </Button>
      </Row>
    </>
  );
}

function RoleMenu({ value, onChange }: { value: Role; onChange: (role: Role) => void }) {
  return (
    <Menu<Role>
      placeholder="Role…"
      align="end"
      value={value}
      onSelect={onChange}
      items={ROLES.map((r) => ({ value: r, label: ROLE_LABEL[r] }))}
      trigger={(open) => <Picker title="Role" label={ROLE_LABEL[value]} open={open} />}
    />
  );
}

function Picker(props: { title: string; label: string; open: () => void }) {
  return (
    <button
      type="button"
      title={props.title}
      onClick={props.open}
      className="flex h-7 items-center gap-1 rounded-md px-2 text-[12px] whitespace-nowrap text-muted max-md:-mx-2 max-md:h-9 max-md:text-[13px] hover:bg-hover hover:text-fg"
    >
      {props.label}
      <ChevronDown className="size-3 text-faint" />
    </button>
  );
}
