import { useEffect } from "react";
import { useSearchParams } from "react-router";
import { useLiveQuery } from "dexie-react-hooks";
import { useUiStore, type ModalKind } from "../store/uiStore";
import { getProject } from "../store/projectStore";
import { ConnectorsModal } from "../features/connectors/connectors-modal";
import { ModelDialog } from "../features/connectors/model-dialog";
import { UsageDialog } from "../features/connectors/usage-dialog";
import { PublishDialog } from "../features/publish/publish-dialog";

const MODALS: ModalKind[] = ["connectors", "model", "publish", "usage"];

export function GlobalModals() {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeModal = useUiStore((state) => state.activeModal);
  const closeModal = useUiStore((state) => state.closeModal);
  const projectId = useUiStore((state) => state.currentProjectId);
  const project = useLiveQuery(
    () => (projectId ? getProject(projectId) : Promise.resolve(undefined)),
    [projectId],
  );

  useEffect(() => {
    const raw = searchParams.get("modal");
    if (raw && (MODALS as string[]).includes(raw) && useUiStore.getState().activeModal !== raw) {
      useUiStore.getState().openModal(raw as ModalKind);
    }
  }, [searchParams]);

  useEffect(() => {
    const params = new URLSearchParams(searchParams);
    if (activeModal) params.set("modal", activeModal);
    else params.delete("modal");
    const current = searchParams.toString();
    const next = params.toString();
    if (current !== next) setSearchParams(params, { replace: true });
  }, [activeModal, searchParams, setSearchParams]);

  const closeActiveModal = () => {
    closeModal();
    const params = new URLSearchParams(searchParams);
    params.delete("modal");
    setSearchParams(params, { replace: true });
  };

  return (
    <>
      <ConnectorsModal
        open={activeModal === "connectors"}
        onOpenChange={(open) => {
          if (!open) closeActiveModal();
        }}
      />
      <ModelDialog
        open={activeModal === "model"}
        onOpenChange={(open) => {
          if (!open) closeActiveModal();
        }}
      />
      <UsageDialog
        open={activeModal === "usage"}
        onOpenChange={(open) => {
          if (!open) closeActiveModal();
        }}
      />
      <PublishDialog
        open={activeModal === "publish"}
        onOpenChange={(open) => {
          if (!open) closeActiveModal();
        }}
        project={project}
      />
    </>
  );
}
