import { useEffect, useState, type ReactNode } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import * as Dialog from "@radix-ui/react-dialog";
import { BrainCircuit, Database, GitBranch, Plug, Plus, X } from "lucide-react";
import { readMcpServers, readModelConfig } from "../../store/settingsStore";
import {
  CONNECTOR_GROUPS,
  isPlannedConnector,
  type ConnectorCard,
} from "./registry";
import { ModelConfigContent } from "./model-dialog";
import { McpConfigContent } from "./mcp-dialog";

const ICONS: Record<string, typeof BrainCircuit> = {
  model: BrainCircuit,
  mcp: Plug,
  plus: Plus,
  stripe: Database,
  github: GitBranch,
  supabase: Database,
};

function CardShell({
  children,
  onClick,
  planned,
}: {
  children: ReactNode;
  onClick?: () => void;
  planned?: boolean;
}) {
  if (planned) {
    return (
      <div
        aria-disabled="true"
        className="relative flex items-start gap-2.5 rounded-card border border-line bg-sidebar p-3 opacity-70"
      >
        {children}
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-start gap-2.5 rounded-card border border-line bg-panel p-3 text-left shadow-card transition hover:border-brand/40"
    >
      {children}
    </button>
  );
}

function CardBody({
  card,
  status,
  dot,
}: {
  card: ConnectorCard;
  status: string;
  dot: "green" | "grey" | "red";
}) {
  const Icon = ICONS[card.icon] ?? Plug;
  return (
    <>
      <span className="grid h-[34px] w-[34px] shrink-0 place-items-center rounded-button bg-brand-soft text-brand">
        <Icon size={17} strokeWidth={1.75} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="text-[14px] font-semibold">{card.name}</span>
          {isPlannedConnector(card) ? (
            <span className="rounded bg-line-soft px-1 text-[10px] text-ink-3">规划中</span>
          ) : (
            <span
              className={`ml-auto h-2 w-2 rounded-full ${
                dot === "green" ? "bg-ok" : dot === "red" ? "bg-danger" : "bg-ink-3"
              }`}
              aria-hidden
            />
          )}
        </span>
        <span className="block text-[11px] text-ink-3">{card.subtitle}</span>
        <span className="mt-1 line-clamp-2 block text-[12.5px] leading-relaxed text-ink-2">{card.description}</span>
        <span className="mt-1 block text-[11px] text-ink-3">{status}</span>
      </span>
    </>
  );
}

export function ConnectorsModal({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [sub, setSub] = useState<"model" | "mcp" | null>(null);
  const model = useLiveQuery(() => readModelConfig(), []);
  const servers = useLiveQuery(() => readMcpServers(), []) ?? [];

  useEffect(() => {
    if (!open) setSub(null);
  }, [open]);

  const mcpTools = servers
    .filter((server) => server.enabled !== false)
    .reduce((total, server) => total + (server.tools?.length ?? 0), 0);
  const mcpError = servers.some((server) => server.lastTest && !server.lastTest.ok);

  const statusFor = (card: ConnectorCard): { status: string; dot: "green" | "grey" | "red" } => {
    if (isPlannedConnector(card)) return { status: "规划中", dot: "grey" };
    if (card.kind === "model") {
      if (!model) return { status: "未配置", dot: "grey" };
      return { status: `${model.model}${model.verified ? "" : " · 未验证"}`, dot: model.verified ? "green" : "grey" };
    }
    if (card.icon === "plus") return { status: "添加服务器 URL", dot: "grey" };
    if (servers.length === 0) return { status: "未连接", dot: "grey" };
    if (mcpError && mcpTools === 0) return { status: "异常", dot: "red" };
    return { status: mcpTools > 0 ? `已连接 ${mcpTools} 个工具` : "未连接", dot: mcpTools > 0 ? "green" : "grey" };
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/30" />
        <Dialog.Content className="atoms-scroll fixed left-1/2 top-1/2 z-50 max-h-[88vh] w-[680px] max-w-[94vw] -translate-x-1/2 -translate-y-1/2 overflow-auto rounded-dialog bg-panel p-5 shadow-dialog">
          <Dialog.Description className="sr-only">连接模型服务、MCP 服务与规划中的能力。</Dialog.Description>
          {sub === null ? (
            <>
              <div className="mb-4 flex items-center justify-between">
                <Dialog.Title className="text-[17px] font-semibold">Connectors</Dialog.Title>
                <Dialog.Close asChild>
                  <button
                    type="button"
                    aria-label="关闭 Connectors"
                    className="grid h-8 w-8 place-items-center rounded-button text-ink-3 hover:bg-line-soft"
                  >
                    <X size={16} strokeWidth={1.75} />
                  </button>
                </Dialog.Close>
              </div>
              {CONNECTOR_GROUPS.map((group) => (
                <section key={group.id} className="mb-4">
                  <h2 className="mb-2 text-[11.5px] font-medium text-ink-3">{group.title}</h2>
                  <div className={`grid gap-2.5 ${group.items.length > 1 ? "sm:grid-cols-2" : "grid-cols-1"}`}>
                    {group.items.map((card) => {
                      const info = statusFor(card);
                      const planned = isPlannedConnector(card);
                      return (
                        <CardShell
                          key={card.id}
                          planned={planned}
                          onClick={() => {
                            if (!isPlannedConnector(card) && card.kind === "model") setSub("model");
                            else setSub("mcp");
                          }}
                        >
                          <CardBody card={card} status={info.status} dot={info.dot} />
                        </CardShell>
                      );
                    })}
                  </div>
                </section>
              ))}
            </>
          ) : sub === "model" ? (
            <ModelConfigContent onBack={() => setSub(null)} onDone={() => setSub(null)} />
          ) : (
            <McpConfigContent onBack={() => setSub(null)} />
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
