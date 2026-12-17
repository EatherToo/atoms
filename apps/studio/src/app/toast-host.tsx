import { useEffect } from "react";
import { useUiStore } from "../store/uiStore";

function ToastItem({ id }: { id: string }) {
  const toast = useUiStore((state) => state.toasts.find((item) => item.id === id));
  const dismiss = useUiStore((state) => state.dismissToast);

  useEffect(() => {
    const timer = setTimeout(() => dismiss(id), 2600);
    return () => clearTimeout(timer);
  }, [id, dismiss]);

  if (!toast) return null;
  return (
    <div className="pointer-events-auto flex items-center gap-2 rounded-button border border-line bg-ink px-3 py-2 text-[12.5px] text-white shadow-dialog">
      <span>{toast.message}</span>
      {toast.actionLabel && toast.onAction ? (
        <button
          type="button"
          onClick={() => {
            toast.onAction?.();
            dismiss(id);
          }}
          className="font-medium text-brand-soft underline-offset-2 hover:underline"
        >
          {toast.actionLabel}
        </button>
      ) : null}
    </div>
  );
}

export function ToastHost() {
  const toasts = useUiStore((state) => state.toasts);
  if (toasts.length === 0) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed bottom-5 left-1/2 z-[100] flex -translate-x-1/2 flex-col items-center gap-2"
    >
      {toasts.map((toast) => (
        <ToastItem key={toast.id} id={toast.id} />
      ))}
    </div>
  );
}
