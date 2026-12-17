import type { AgentSession } from "../session.js";

/** Public session operations needed by RPC; no dependency on concrete state. */
export type SessionPort = Pick<
  AgentSession,
  | "sessionId"
  | "start"
  | "snapshot"
  | "steer"
  | "enqueue"
  | "cancelInput"
  | "resumeQueue"
  | "waitForIdle"
  | "cancelActive"
  | "respond"
  | "close"
  | "observe"
>;
