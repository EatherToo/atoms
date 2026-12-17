import { useLiveQuery } from "dexie-react-hooks";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { readUsage } from "../../store/usageStore";

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-card border border-line bg-sidebar px-3 py-2">
      <div className="text-[11.5px] text-ink-3">{label}</div>
      <div className="mt-0.5 text-[18px] font-semibold tabular-nums">{value.toLocaleString("zh-CN")}</div>
    </div>
  );
}

export function UsageDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const llm = useLiveQuery(() => readUsage("llm"), []);
  const tool = useLiveQuery(() => readUsage("tool"), []);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/30" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[420px] max-w-[92vw] -translate-x-1/2 -translate-y-1/2 rounded-dialog bg-panel p-5 shadow-dialog">
          <div className="mb-4 flex items-center justify-between">
            <Dialog.Title className="text-[16px] font-semibold">今日用量</Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" aria-label="关闭用量" className="grid h-8 w-8 place-items-center rounded-button text-ink-3 hover:bg-line-soft">
                <X size={15} strokeWidth={1.75} />
              </button>
            </Dialog.Close>
          </div>
          <Dialog.Description className="mb-4 text-[12px] text-ink-2">仅统计本机，无云端额度。</Dialog.Description>
          <div className="grid grid-cols-2 gap-2">
            <Stat label="模型调用次数" value={llm?.calls ?? 0} />
            <Stat label="工具调用次数" value={tool?.toolCalls ?? 0} />
            <Stat label="输入 token" value={llm?.promptTokens ?? 0} />
            <Stat label="输出 token" value={llm?.completionTokens ?? 0} />
          </div>
          <p className="mt-4 text-[11.5px] text-ink-3">统计按本地时区自然日累计，每日 00:00 重置。</p>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
