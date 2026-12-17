import type { DbErrorCode } from "./engine/names.js";

export const CSP_BASE =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'";
export const CSP_PREVIEW = `${CSP_BASE}; connect-src 'none'`;
export const CSP_PUBLISH = `${CSP_BASE}; connect-src 'self'`;
export const CSP_EXPORT = `${CSP_BASE}; connect-src 'none'`;
/** Publish HTML response header: the meta CSP plus frame-ancestors (meta cannot carry it). */
export const CSP_PUBLISH_HEADER = `${CSP_PUBLISH}; frame-ancestors 'none'`;

export const ATOMS_APP_SOURCE = "atoms-app";
export const ATOMS_HOST_SOURCE = "atoms-host";

export const DB_METHODS = ["list", "get", "count", "insert", "update", "remove"] as const;
export type DbMethod = (typeof DB_METHODS)[number];

export interface AtomsRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DesignSelectStyles {
  color: string;
  bg: string;
  fontSize: string;
  fontWeight: string;
  radius: string;
  textAlign: string;
  paddingX: number;
  paddingY: number;
}

export interface ReadyMessage {
  source: typeof ATOMS_APP_SOURCE;
  type: "ready";
}

export interface DesignHoverMessage {
  source: typeof ATOMS_APP_SOURCE;
  type: "design:hover";
  fid: string;
  tag: string;
  label: string;
  rect: AtomsRect;
}

export interface DesignSelectMessage {
  source: typeof ATOMS_APP_SOURCE;
  type: "design:select";
  fid: string;
  tag: string;
  label: string;
  rect: AtomsRect;
  text: string;
  styles: DesignSelectStyles;
  hasChildElements: boolean;
  page?: string;
}

export interface DesignClearMessage {
  source: typeof ATOMS_APP_SOURCE;
  type: "design:clear";
}

export interface DesignExitRequestMessage {
  source: typeof ATOMS_APP_SOURCE;
  type: "design:exit-request";
}

export interface ConsoleMessage {
  source: typeof ATOMS_APP_SOURCE;
  type: "console";
  level: "error" | "warn";
  message: string;
  ts: number;
}

export interface DbReqMessage {
  source: typeof ATOMS_APP_SOURCE;
  type: "db:req";
  id: string;
  method: DbMethod;
  collection: string;
  args: Record<string, unknown>;
}

export const AI_CHAT_ROLES = ["system", "user", "assistant"] as const;
export type AiChatRole = (typeof AI_CHAT_ROLES)[number];

export interface AiChatMessage {
  role: AiChatRole;
  content: string;
}

/** Generated app (Studio preview only) → host: ask the configured model for a reply. */
export interface AiReqMessage {
  source: typeof ATOMS_APP_SOURCE;
  type: "ai:req";
  id: string;
  messages: AiChatMessage[];
}

export type AtomsAppMessage =
  | ReadyMessage
  | DesignHoverMessage
  | DesignSelectMessage
  | DesignClearMessage
  | DesignExitRequestMessage
  | ConsoleMessage
  | DbReqMessage
  | AiReqMessage;

export interface DesignModeMessage {
  source: typeof ATOMS_HOST_SOURCE;
  type: "design:mode";
  on: boolean;
}

export interface DesignExitMessage {
  source: typeof ATOMS_HOST_SOURCE;
  type: "design:exit";
}

export interface NavMessage {
  source: typeof ATOMS_HOST_SOURCE;
  type: "nav";
  page: string;
}

export interface DbResOkMessage {
  source: typeof ATOMS_HOST_SOURCE;
  type: "db:res";
  id: string;
  ok: true;
  data?: unknown;
}

export interface DbResErrorMessage {
  source: typeof ATOMS_HOST_SOURCE;
  type: "db:res";
  id: string;
  ok: false;
  error: { code: string; message: string };
}

export type DbResMessage = DbResOkMessage | DbResErrorMessage;

export interface AiResOkMessage {
  source: typeof ATOMS_HOST_SOURCE;
  type: "ai:res";
  id: string;
  ok: true;
  text: string;
}

export interface AiResErrorMessage {
  source: typeof ATOMS_HOST_SOURCE;
  type: "ai:res";
  id: string;
  ok: false;
  error: { code: string; message: string };
}

export type AiResMessage = AiResOkMessage | AiResErrorMessage;

export interface PingMessage {
  source: typeof ATOMS_HOST_SOURCE;
  type: "ping";
  id: string;
}

export type AtomsHostMessage =
  | DesignModeMessage
  | DesignExitMessage
  | NavMessage
  | DbResMessage
  | AiResMessage
  | PingMessage;

export type AtomsMessage = AtomsAppMessage | AtomsHostMessage;

export const ATOMS_APP_MESSAGE_TYPES = [
  "ready",
  "design:hover",
  "design:select",
  "design:clear",
  "design:exit-request",
  "console",
  "db:req",
  "ai:req",
] as const;

export const ATOMS_HOST_MESSAGE_TYPES = [
  "design:mode",
  "design:exit",
  "nav",
  "db:res",
  "ai:res",
  "ping",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isRect(value: unknown): value is AtomsRect {
  return (
    isRecord(value) &&
    isFiniteNumber(value.x) &&
    isFiniteNumber(value.y) &&
    isFiniteNumber(value.w) &&
    isFiniteNumber(value.h)
  );
}

function isStyles(value: unknown): value is DesignSelectStyles {
  return (
    isRecord(value) &&
    typeof value.color === "string" &&
    typeof value.bg === "string" &&
    typeof value.fontSize === "string" &&
    typeof value.fontWeight === "string" &&
    typeof value.radius === "string" &&
    typeof value.textAlign === "string" &&
    isFiniteNumber(value.paddingX) &&
    isFiniteNumber(value.paddingY)
  );
}

export function isDbMethod(value: unknown): value is DbMethod {
  return typeof value === "string" && (DB_METHODS as readonly string[]).includes(value);
}

export function isDbReqMessage(value: unknown): value is DbReqMessage {
  return (
    isRecord(value) &&
    value.source === ATOMS_APP_SOURCE &&
    value.type === "db:req" &&
    typeof value.id === "string" &&
    isDbMethod(value.method) &&
    typeof value.collection === "string" &&
    isRecord(value.args)
  );
}

export function isDbResMessage(value: unknown): value is DbResMessage {
  if (
    !isRecord(value) ||
    value.source !== ATOMS_HOST_SOURCE ||
    value.type !== "db:res" ||
    typeof value.id !== "string" ||
    typeof value.ok !== "boolean"
  ) {
    return false;
  }
  if (value.ok) return true;
  return (
    isRecord(value.error) &&
    typeof value.error.code === "string" &&
    typeof value.error.message === "string"
  );
}

function isAiChatMessage(value: unknown): value is AiChatMessage {
  return (
    isRecord(value) &&
    typeof value.role === "string" &&
    (AI_CHAT_ROLES as readonly string[]).includes(value.role) &&
    typeof value.content === "string"
  );
}

export function isAiReqMessage(value: unknown): value is AiReqMessage {
  return (
    isRecord(value) &&
    value.source === ATOMS_APP_SOURCE &&
    value.type === "ai:req" &&
    typeof value.id === "string" &&
    Array.isArray(value.messages) &&
    value.messages.length > 0 &&
    value.messages.length <= 32 &&
    value.messages.every(isAiChatMessage)
  );
}

export function isAiResMessage(value: unknown): value is AiResMessage {
  if (
    !isRecord(value) ||
    value.source !== ATOMS_HOST_SOURCE ||
    value.type !== "ai:res" ||
    typeof value.id !== "string" ||
    typeof value.ok !== "boolean"
  ) {
    return false;
  }
  if (value.ok) return typeof value.text === "string";
  return (
    isRecord(value.error) &&
    typeof value.error.code === "string" &&
    typeof value.error.message === "string"
  );
}

export function isAtomsAppMessage(value: unknown): value is AtomsAppMessage {
  if (!isRecord(value) || value.source !== ATOMS_APP_SOURCE) return false;
  switch (value.type) {
    case "ready":
    case "design:clear":
    case "design:exit-request":
      return true;
    case "design:hover":
      return (
        typeof value.fid === "string" &&
        typeof value.tag === "string" &&
        typeof value.label === "string" &&
        isRect(value.rect)
      );
    case "design:select":
      return (
        typeof value.fid === "string" &&
        typeof value.tag === "string" &&
        typeof value.label === "string" &&
        isRect(value.rect) &&
        typeof value.text === "string" &&
        isStyles(value.styles) &&
        typeof value.hasChildElements === "boolean" &&
        (value.page === undefined || typeof value.page === "string")
      );
    case "console":
      return (
        (value.level === "error" || value.level === "warn") &&
        typeof value.message === "string" &&
        isFiniteNumber(value.ts)
      );
    case "db:req":
      return (
        typeof value.id === "string" &&
        isDbMethod(value.method) &&
        typeof value.collection === "string" &&
        isRecord(value.args)
      );
    case "ai:req":
      return isAiReqMessage(value);
    default:
      return false;
  }
}

export function isAtomsHostMessage(value: unknown): value is AtomsHostMessage {
  if (!isRecord(value) || value.source !== ATOMS_HOST_SOURCE) return false;
  switch (value.type) {
    case "design:exit":
      return true;
    case "design:mode":
      return typeof value.on === "boolean";
    case "nav":
      return typeof value.page === "string";
    case "ping":
      return typeof value.id === "string";
    case "db:res":
      return isDbResMessage(value);
    case "ai:res":
      return isAiResMessage(value);
    default:
      return false;
  }
}

export function isAtomsMessage(value: unknown): value is AtomsMessage {
  return isAtomsAppMessage(value) || isAtomsHostMessage(value);
}

/** Error codes the application-facing adapters may surface. */
export type AtomsDbErrorCode = DbErrorCode;
