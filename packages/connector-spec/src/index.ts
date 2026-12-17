export type ConnectorKind = "model" | "mcp";

export interface ConfigFieldOption {
  value: string;
  label: string;
}

export interface ConfigField {
  key: string;
  label: string;
  type: "text" | "password" | "url" | "select";
  required: boolean;
  secret?: boolean;
  placeholder?: string;
  defaultValue?: string;
  options?: readonly ConfigFieldOption[];
  help?: string;
  /** Optional datalist suggestions for free-form text fields (e.g. model names). */
  suggestions?: readonly string[];
}

export interface ConnectorTestResult {
  ok: boolean;
  message: string;
  latencyMs?: number;
  detail?: string;
}

export type ToolEffect = "read" | "write";

export interface ToolDescriptor {
  name: string;
  description: string;
  inputSchema: unknown;
  effect: ToolEffect;
}

export interface ConnectorDefinition {
  id: string;
  kind: ConnectorKind;
  name: string;
  subtitle: string;
  description: string;
  icon: string;
  configSchema: ConfigField[];
  test(config: Record<string, string>): Promise<ConnectorTestResult>;
}

export type ConnectorConfig = Record<string, string | undefined>;
export type ConfigErrors = Record<string, string>;

export type ConfigValidationResult =
  | { ok: true; data: Record<string, string> }
  | { ok: false; errors: ConfigErrors };

export const WRITE_TOOL_NAME_PATTERN = /create|update|delete|write|post|send/i;

export function toolRequiresConfirmation(name: string, effect?: ToolEffect): boolean {
  return effect === "write" || WRITE_TOOL_NAME_PATTERN.test(name);
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function validateConnectorConfig(
  fields: readonly ConfigField[],
  config: Readonly<Record<string, unknown>> | null | undefined,
): ConfigValidationResult {
  const errors: ConfigErrors = {};
  const data: Record<string, string> = {};

  for (const field of fields) {
    const raw = config ? config[field.key] : undefined;
    if (raw !== undefined && raw !== null && typeof raw !== "string") {
      errors[field.key] = `${field.label} 格式不正确`;
      continue;
    }

    let value = (raw ?? "").trim();
    if (value === "" && field.defaultValue !== undefined) value = field.defaultValue.trim();

    if (value === "") {
      if (field.required) {
        errors[field.key] = field.type === "select" ? `请选择${field.label}` : `请填写${field.label}`;
      } else {
        data[field.key] = "";
      }
      continue;
    }

    if (field.type === "url" && !isHttpUrl(value)) {
      errors[field.key] = `${field.label} 需为 http(s) URL`;
      continue;
    }

    if (field.type === "select" && field.options?.length && !field.options.some((option) => option.value === value)) {
      errors[field.key] = `${field.label} 不是可选项`;
      continue;
    }

    data[field.key] = value;
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, data };
}

export const validateConfig = validateConnectorConfig;
