import type { Project } from "../../store/types";
import { ProjectPublishDialog } from "./project-publish-dialog";

export function PublishDialog({
  project,
  open,
  onOpenChange,
}: {
  project: Project | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  if (!project?.sourceRevision) return null;
  return (
    <ProjectPublishDialog
      key={project.id}
      project={project}
      open={open}
      onOpenChange={onOpenChange}
    />
  );
}
