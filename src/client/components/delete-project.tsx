import type { Project } from "../../shared/model";
import { useWorkspace } from "../sync/use-workspace";
import { ConfirmDialog } from "./confirm";
import { toast } from "./toast";

export function DeleteProjectDialog(props: {
  project: Project;
  onDeleted?: () => void;
  onClose: () => void;
}) {
  const { sync } = useWorkspace();
  return (
    <ConfirmDialog
      title={`Delete project ${props.project.name}?`}
      body="This permanently deletes the project and every issue in it, with their comments. It cannot be undone."
      confirmLabel="Delete project"
      typeToConfirm={props.project.key}
      onConfirm={async () => {
        try {
          await sync.deleteProject(props.project.id);
          toast(`Deleted project ${props.project.key}`);
          props.onDeleted?.();
        } catch (e) {
          toast((e as Error).message, "error");
        }
      }}
      onClose={props.onClose}
    />
  );
}
