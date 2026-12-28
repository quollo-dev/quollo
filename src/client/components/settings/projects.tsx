import { useLiveQuery } from "@tanstack/react-db";
import { Plus } from "lucide-react";
import { useState } from "react";
import type { Project } from "../../../shared/model";
import { useWorkspace } from "../../sync/use-workspace";
import { ConfirmDialog } from "../confirm";
import { DeleteProjectDialog } from "../delete-project";
import { ProjectBadge } from "../issue-fields";
import { Button, Toggle } from "../ui";
import { DeleteButton, EditableName, Note, Row, Section, attempt } from "./section";

export function ProjectsSection() {
  const { sync, openNewProject } = useWorkspace();
  const { data: projects = [] } = useLiveQuery(() => sync.projects);
  const [deleting, setDeleting] = useState<Project | null>(null);
  /** Backlog being turned off while it still holds issues. */
  const [emptying, setEmptying] = useState<{ project: Project; issues: number } | null>(null);

  const setBacklog = (project: Project, backlogEnabled: boolean) =>
    attempt(() => sync.updateProject({ id: project.id, backlogEnabled }));

  return (
    <Section
      title="Projects"
      action={
        <Button size="sm" onClick={openNewProject}>
          <Plus className="size-3.5" /> New project
        </Button>
      }
    >
      {projects.length === 0 && <Note>No projects yet.</Note>}
      {projects.map((p) => (
        <Row key={p.id}>
          <ProjectBadge project={p} />
          <EditableName
            value={p.name}
            label={`Name of project ${p.key}`}
            maxLength={100}
            onSave={(name) => attempt(() => sync.updateProject({ id: p.id, name }))}
          />
          <label
            title="New issues start in Backlog instead of Todo"
            className="flex shrink-0 cursor-pointer items-center gap-2 text-[12px] text-muted select-none"
          >
            <Toggle
              checked={p.backlogEnabled}
              onChange={(on) => {
                const issues = sync.issues.toArray.filter(
                  (i) => i.projectId === p.id && i.status === "backlog",
                ).length;
                if (!on && issues > 0) setEmptying({ project: p, issues });
                else void setBacklog(p, on);
              }}
            />
            Backlog
          </label>
          <DeleteButton title={`Delete project ${p.name}`} onClick={() => setDeleting(p)} />
        </Row>
      ))}
      {deleting && <DeleteProjectDialog project={deleting} onClose={() => setDeleting(null)} />}
      {emptying && (
        <ConfirmDialog
          title={`Turn off Backlog in ${emptying.project.name}?`}
          body={`${emptying.issues === 1 ? "The issue in Backlog moves" : `The ${emptying.issues} issues in Backlog move`} to Todo.`}
          confirmLabel="Turn off"
          onConfirm={() => setBacklog(emptying.project, false)}
          onClose={() => setEmptying(null)}
        />
      )}
    </Section>
  );
}
