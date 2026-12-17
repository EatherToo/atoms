import { newId } from "../lib/id";
import { db } from "./dexie";
import type { ModelSetting, SettingKey, SettingValues, UiSetting, WorkspaceSetting } from "./types";

export async function readSetting<K extends SettingKey>(key: K): Promise<SettingValues[K] | undefined> {
  const row = await db.settings.get(key);
  return row?.value as SettingValues[K] | undefined;
}

export async function writeSetting<K extends SettingKey>(key: K, value: SettingValues[K]): Promise<void> {
  await db.settings.put({ key, value });
}

export async function deleteSetting(key: SettingKey): Promise<void> {
  await db.settings.delete(key);
}

/** API Key 只存本机 IndexedDB（settings.model），其它任何表都不写。 */
export async function readModelConfig(): Promise<ModelSetting | undefined> {
  return readSetting("model");
}

export async function writeModelConfig(config: ModelSetting): Promise<void> {
  await writeSetting("model", config);
}

export async function clearModelConfig(): Promise<void> {
  await deleteSetting("model");
}

export async function readPublishKey(): Promise<string | undefined> {
  return readSetting("publishKey");
}

export async function writePublishKey(key: string): Promise<void> {
  await writeSetting("publishKey", key);
}

export async function readMcpServers(): Promise<SettingValues["mcpServers"]> {
  return (await readSetting("mcpServers")) ?? [];
}

export async function writeMcpServers(servers: SettingValues["mcpServers"]): Promise<void> {
  await writeSetting("mcpServers", servers);
}

export async function ensureWorkspace(): Promise<WorkspaceSetting> {
  const existing = await readSetting("workspace");
  if (existing) return existing;
  const workspace: WorkspaceSetting = { id: newId(), name: "我的工作区" };
  await writeSetting("workspace", workspace);
  return workspace;
}

export const DEFAULT_UI_SETTINGS: UiSetting = {
  sidebarCollapsed: false,
  chatWidth: 360,
  deviceMode: "desktop",
  connectorsDismissed: false,
};

export async function readUiSettings(): Promise<UiSetting> {
  const stored = await readSetting("ui");
  return { ...DEFAULT_UI_SETTINGS, ...(stored ?? {}) };
}

export async function updateUiSettings(patch: Partial<UiSetting>): Promise<UiSetting> {
  const next = { ...(await readUiSettings()), ...patch };
  await writeSetting("ui", next);
  return next;
}

export async function updateWorkspaceName(name: string): Promise<WorkspaceSetting> {
  const current = await ensureWorkspace();
  const next = { ...current, name };
  await writeSetting("workspace", next);
  return next;
}
