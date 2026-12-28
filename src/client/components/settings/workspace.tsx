import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { api } from "../../api";
import { useWorkspace } from "../../sync/use-workspace";
import { ConfirmDialog } from "../confirm";
import { toast } from "../toast";
import { Button } from "../ui";
import { EditableName, Row, Section, attempt } from "./section";

export function WorkspaceSection() {
  const { workspace } = useWorkspace();
  const router = useRouter();
  const [deleting, setDeleting] = useState(false);
  const id = workspace.workspaceId;

  return (
    <Section title="Workspace">
      <Row>
        <span className="w-16 shrink-0 text-muted">Name</span>
        <EditableName
          value={workspace.name}
          label="Workspace name"
          maxLength={80}
          onSave={async (name) => {
            if (await attempt(() => api.renameWorkspace(id, name))) await router.invalidate();
          }}
        />
      </Row>
      <Row>
        <span className="min-w-0 flex-1 text-muted">
          Delete this workspace with all its projects and issues
        </span>
        <Button size="sm" onClick={() => setDeleting(true)}>
          Delete workspace
        </Button>
      </Row>
      {deleting && (
        <ConfirmDialog
          title={`Delete ${workspace.name}?`}
          body="This permanently deletes the workspace for everyone in it: every project, issue and comment. It cannot be undone."
          confirmLabel="Delete workspace"
          typeToConfirm={workspace.slug}
          onConfirm={async () => {
            if (!(await attempt(() => api.deleteWorkspace(id)))) return;
            toast(`Deleted ${workspace.name}`);
            await router.navigate({ to: "/", search: { pick: true } });
          }}
          onClose={() => setDeleting(false)}
        />
      )}
    </Section>
  );
}
