import { useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import * as Dialog from "@radix-ui/react-dialog";
import * as Switch from "@radix-ui/react-switch";
import { ArrowLeft, Loader2, RefreshCw, Trash2 } from "lucide-react";
import type { McpServerSetting } from "../../store/types";
import { readMcpServers, writeMcpServers } from "../../store/settingsStore";
import { newId } from "../../lib/id";
import { deriveMcpServerName } from "./registry";
import { discoverMcpTools, McpClientError, parseMcpHeaders } from "./mcp-client";
import type { ToolDescriptor } from "@atoms/connector-spec";

function errorText(error: unknown): string {
  if (error instanceof McpClientError) return error.hint ? `${error.message} · ${error.hint}` : error.message;
  return error instanceof Error ? error.message : "MCP 连接失败";
}

function requiredParams(schema: unknown): string[] {
  if (!schema || typeof schema !== "object") return [];
  const required = (schema as { required?: unknown }).required;
  return Array.isArray(required) ? required.filter((item): item is string => typeof item === "string") : [];
}

function ToolList({ tools }: { tools: ToolDescriptor[] }) {
  return (
    <ul className="mt-1.5 space-y-1">
      {tools.map((tool) => (
        <li key={tool.name} className="rounded-button border border-line-soft px-2 py-1.5 text-[11.5px]">
          <div className="flex items-center gap-1.5">
            <span className="font-medium text-ink">{tool.name}</span>
            <span
              className={`rounded px-1 text-[10px] ${
                tool.effect === "write" ? "bg-warn/10 text-warn" : "bg-ok/10 text-ok"
              }`}
            >
              {tool.effect}
            </span>
            {requiredParams(tool.inputSchema).length > 0 ? (
              <span className="text-ink-3">必填：{requiredParams(tool.inputSchema).join(", ")}</span>
            ) : null}
          </div>
          {tool.description ? <p className="mt-0.5 text-ink-3">{tool.description}</p> : null}
        </li>
      ))}
    </ul>
  );
}

function ServerRow({ server }: { server: McpServerSetting }) {
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const status = server.lastTest?.ok
    ? `已连接 ${server.tools?.length ?? 0} 个工具`
    : server.lastTest
      ? "异常"
      : "未连接";

  const patch = async (updates: Partial<McpServerSetting>) => {
    const latest = await readMcpServers();
    await writeMcpServers(latest.map((item) => (item.id === server.id ? { ...item, ...updates } : item)));
  };

  const refresh = async () => {
    setBusy(true);
    try {
      const discovery = await discoverMcpTools({ url: server.url, ...(server.headers ? { headers: server.headers } : {}) });
      await patch({
        tools: discovery.tools,
        lastTest: { ok: true, message: `连接成功 · ${discovery.tools.length} 个工具` },
      });
      setOpen(true);
    } catch (error) {
      await patch({ lastTest: { ok: false, message: errorText(error) } });
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="rounded-card border border-line bg-panel p-2.5">
      <div className="flex items-center gap-2">
        <span
          className={`h-2 w-2 shrink-0 rounded-full ${
            server.lastTest?.ok ? "bg-ok" : server.lastTest ? "bg-danger" : "bg-ink-3"
          }`}
          aria-hidden
        />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[12.5px] font-medium">{server.name}</div>
          <div className="truncate text-[11px] text-ink-3">
            {server.url} · {status}
          </div>
        </div>
        <Switch.Root
          aria-label={`启用 ${server.name}`}
          checked={server.enabled}
          onCheckedChange={(checked) => void patch({ enabled: checked })}
          className="relative h-4 w-7 rounded-full bg-line data-[state=checked]:bg-brand"
        >
          <Switch.Thumb className="block h-3 w-3 translate-x-0.5 rounded-full bg-white transition-transform data-[state=checked]:translate-x-3.5" />
        </Switch.Root>
        <button
          type="button"
          aria-label={`刷新 ${server.name} 工具`}
          title="刷新工具"
          disabled={busy}
          onClick={() => void refresh()}
          className="grid h-7 w-7 place-items-center rounded-button text-ink-2 hover:bg-line-soft disabled:opacity-50"
        >
          {busy ? <Loader2 size={13} className="atoms-spin" /> : <RefreshCw size={13} strokeWidth={1.75} />}
        </button>
        <button
          type="button"
          aria-label={`删除 ${server.name}`}
          title="删除"
          onClick={() => {
            void readMcpServers().then((latest) =>
              writeMcpServers(latest.filter((item) => item.id !== server.id)),
            );
          }}
          className="grid h-7 w-7 place-items-center rounded-button text-danger hover:bg-danger/5"
        >
          <Trash2 size={13} strokeWidth={1.75} />
        </button>
      </div>
      {server.lastTest && !server.lastTest.ok ? (
        <p className="mt-1.5 pl-4 text-[11.5px] text-danger">{server.lastTest.message}</p>
      ) : null}
      {server.tools && server.tools.length > 0 ? (
        <div className="mt-2 pl-4">
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            className="text-[11.5px] text-ink-2 underline-offset-2 hover:underline"
          >
            {open ? "收起工具" : `查看 ${server.tools.length} 个工具`}
          </button>
          {open ? <ToolList tools={server.tools} /> : null}
        </div>
      ) : null}
    </li>
  );
}

export function McpConfigContent({ onBack }: { onBack?: (() => void) | undefined }) {
  const servers = useLiveQuery(() => readMcpServers(), []) ?? [];
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [headers, setHeaders] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const [tools, setTools] = useState<ToolDescriptor[] | null>(null);

  const parsedHeaders = () => parseMcpHeaders(headers);
  const validate = (): { headers: Record<string, string> } | null => {
    if (!url.trim()) {
      setStatus({ ok: false, message: "请填写服务器 URL" });
      return null;
    }
    try {
      const parsed = new URL(url.trim());
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("bad protocol");
    } catch {
      setStatus({ ok: false, message: "URL 需以 http(s):// 开头" });
      return null;
    }
    const parsed = parsedHeaders();
    if (!parsed.ok) {
      setStatus({ ok: false, message: parsed.message });
      return null;
    }
    return { headers: parsed.headers };
  };

  const test = async () => {
    const parsed = validate();
    if (!parsed) return;
    setBusy(true);
    setStatus(null);
    setTools(null);
    try {
      const discovery = await discoverMcpTools({ url: url.trim(), ...(Object.keys(parsed.headers).length ? { headers: parsed.headers } : {}) });
      setTools(discovery.tools);
      setStatus({ ok: true, message: `连接成功 · ${discovery.tools.length} 个工具` });
    } catch (error) {
      setStatus({ ok: false, message: errorText(error) });
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    const parsed = validate();
    if (!parsed) return;
    const server: McpServerSetting = {
      id: newId(),
      name: name.trim() || deriveMcpServerName(url),
      url: url.trim(),
      ...(Object.keys(parsed.headers).length ? { headers: parsed.headers } : {}),
      enabled: true,
      ...(tools ? { tools } : {}),
      ...(status ? { lastTest: { ok: status.ok, message: status.message } } : {}),
    };
    const latest = await readMcpServers();
    await writeMcpServers([...latest, server]);
    setName("");
    setUrl("");
    setHeaders("");
    setTools(null);
    setStatus(null);
  };

  return (
    <div>
      <div className="mb-4 flex items-center gap-2">
        {onBack ? (
          <button
            type="button"
            aria-label="返回 Connectors"
            onClick={onBack}
            className="grid h-7 w-7 place-items-center rounded-button text-ink-2 hover:bg-line-soft"
          >
            <ArrowLeft size={15} strokeWidth={1.75} />
          </button>
        ) : null}
        <div>
          <Dialog.Title className="text-[16px] font-semibold">MCP 服务</Dialog.Title>
          <p className="text-[11.5px] text-ink-3">Streamable HTTP · 工具会挂到 Agent 上</p>
        </div>
      </div>

      <div className="space-y-2">
        {servers.length === 0 ? (
          <p className="text-[12px] text-ink-3">还没有保存的 MCP 服务器。</p>
        ) : (
          <ul className="atoms-scroll max-h-[260px] space-y-2 overflow-auto">
            {servers.map((server) => (
              <ServerRow key={server.id} server={server} />
            ))}
          </ul>
        )}

        <div className="rounded-card border border-line bg-sidebar p-3">
          <div className="mb-2 text-[12px] font-medium">添加服务器</div>
          <div className="space-y-2">
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="名称（默认取 host）"
              aria-label="MCP 服务器名称"
              className="h-8 w-full rounded-input border border-line bg-panel px-2.5 text-[12px] outline-none focus:border-brand/60"
            />
            <input
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://atoms-mcp-demo.<sub>.workers.dev/mcp"
              aria-label="MCP 服务器 URL"
              className="h-8 w-full rounded-input border border-line bg-panel px-2.5 text-[12px] outline-none focus:border-brand/60"
            />
            <textarea
              value={headers}
              onChange={(event) => setHeaders(event.target.value)}
              placeholder='可选 Headers（JSON），例如 {"Authorization":"Bearer …"}'
              aria-label="MCP 自定义 Headers"
              rows={2}
              className="w-full resize-none rounded-input border border-line bg-panel px-2.5 py-1.5 text-[12px] outline-none focus:border-brand/60"
            />
            {status ? (
              <p className={`text-[11.5px] ${status.ok ? "text-ok" : "text-danger"}`}>{status.message}</p>
            ) : null}
            {tools ? <ToolList tools={tools} /> : null}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void test()}
                disabled={busy}
                className="inline-flex h-8 items-center gap-1.5 rounded-button border border-line bg-panel px-3 text-[12px] text-ink-2 hover:bg-line-soft disabled:opacity-50"
              >
                {busy ? <Loader2 size={13} className="atoms-spin" /> : null}
                测试连接
              </button>
              <button
                type="button"
                onClick={() => void add()}
                className="h-8 rounded-button bg-brand px-3 text-[12px] font-medium text-white hover:bg-brand-hover"
              >
                添加服务器
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function McpDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/30" />
        <Dialog.Content className="atoms-scroll fixed left-1/2 top-1/2 z-50 max-h-[88vh] w-[560px] max-w-[92vw] -translate-x-1/2 -translate-y-1/2 overflow-auto rounded-dialog bg-panel p-5 shadow-dialog">
          <Dialog.Description className="sr-only">配置 Streamable HTTP MCP 服务器</Dialog.Description>
          <McpConfigContent />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
