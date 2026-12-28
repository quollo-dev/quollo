import { useRouter } from "@tanstack/react-router";
import { api } from "../../api";
import { useWorkspace } from "../../sync/use-workspace";
import { Avatar, Button } from "../ui";
import { Row, Section, attempt } from "./section";

export function AccountSection() {
  const { me } = useWorkspace();
  const router = useRouter();
  return (
    <Section title="Account">
      <Row>
        <Avatar name={me.name} size={22} />
        <span className="min-w-0 flex-1 truncate">{me.name}</span>
        <Button
          size="sm"
          className="border-red-500/30! bg-red-500/10! text-red-600! hover:bg-red-500/20! dark:text-red-400!"
          onClick={async () => {
            if (!(await attempt(api.logout))) return;
            await router.invalidate();
            await router.navigate({ to: "/", search: { pick: true } });
          }}
        >
          Sign out
        </Button>
      </Row>
    </Section>
  );
}
