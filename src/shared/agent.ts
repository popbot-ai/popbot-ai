/**
 * Agent event stream — what the main process pushes to the renderer for a
 * live chat session. Modeled on the Claude Agent SDK's event shape so the
 * stub backend and the real backend produce indistinguishable streams.
 */

import type { ChatRecord, MessageRecord } from './persistence';

export type AgentEventType =
  | 'message-start'
  | 'text-delta'
  | 'tool-use'
  | 'tool-result'
  | 'permission-request'
  | 'message-end'
  | 'session-status'
  | 'usage'
  | 'compaction'
  | 'note'
  | 'error';

export interface MessageStartEvent {
  type: 'message-start';
  chatId: string;
  messageId: string;
  role: 'agent';
  ts: number;
}

export interface TextDeltaEvent {
  type: 'text-delta';
  chatId: string;
  messageId: string;
  delta: string;
  ts: number;
}

export interface ToolUseEvent {
  type: 'tool-use';
  chatId: string;
  messageId: string;
  toolUseId: string;
  name: string;
  args: Record<string, unknown>;
  ts: number;
}

export interface ToolResultEvent {
  type: 'tool-result';
  chatId: string;
  messageId: string;
  toolUseId: string;
  isError: boolean;
  /** Stringified result (markdown / text / JSON). */
  text: string;
  ts: number;
}

export interface PermissionRequestEvent {
  type: 'permission-request';
  chatId: string;
  permissionId: string;
  tool: string;
  args: Record<string, unknown>;
  /** Agent's stated reason for wanting this. */
  reason?: string;
  ts: number;
}

export interface MessageEndEvent {
  type: 'message-end';
  chatId: string;
  messageId: string;
  ts: number;
}

/**
 * The backend has actually STARTED a turn — Claude's SDK `system`/`init`
 * message. Distinct from `session-status: 'running'`, which AgentHost
 * emits itself the moment a user hits send; this one means the CLI
 * dequeued the message and is working on it.
 *
 * That difference is what lets AgentHost tell "the agent finished
 * everything you asked" from "the agent finished the previous thing and
 * your message is still sitting in its queue".
 */
export interface TurnStartEvent {
  type: 'turn-start';
  chatId: string;
  ts: number;
}

/**
 * A message the user sent mid-turn was folded INTO the turn already
 * running (Codex app-server `turn/steer`), rather than queued behind it.
 * The model sees it at its next step, and it will never get a turn — or
 * a `turn-start` — of its own.
 *
 * AgentHost needs to be told, because from the outside a steered message
 * looks exactly like one still waiting in a queue: without this the chat
 * would be held in 'run' after the turn ends, and the stall clock armed
 * by the send would keep ticking over what may be minutes of perfectly
 * healthy tool execution.
 */
export interface TurnSteeredEvent {
  type: 'turn-steered';
  chatId: string;
  ts: number;
}

export interface SessionStatusEvent {
  type: 'session-status';
  chatId: string;
  status: 'running' | 'idle' | 'paused' | 'errored' | 'complete';
  ts: number;
}

export interface UsageEvent {
  type: 'usage';
  chatId: string;
  tokens: { used: number; budget: number };
  ts: number;
}

/**
 * Compaction lifecycle — the backend summarizing its own conversation
 * context, whether the user asked for it (the composer's context gauge,
 * or a typed `/compact`) or the CLI did it on its own as the window
 * filled up. `started` and `failed` are transient (the renderer shows
 * them as ephemeral rows, like diagnostics); only `done` is written to
 * the transcript.
 */
export interface CompactionEvent {
  type: 'compaction';
  chatId: string;
  phase: 'started' | 'done' | 'failed';
  /** Who asked: the user, or the CLI's autocompact. Known on `done`. */
  trigger?: 'manual' | 'auto';
  /** Context tokens before and after the summary, when reported. */
  preTokens?: number;
  postTokens?: number;
  durationMs?: number;
  /** Why it failed, e.g. "Not enough messages to compact." */
  error?: string;
  ts: number;
}

/**
 * A durable note from the backend for the transcript — a cloud session
 * was created, ended, or its branch was pushed. Persisted by AgentHost
 * as a system row (`<prefix>: text`, the prefix picks the row style)
 * and re-broadcast as `message-added`; unlike `error`, it survives
 * reloads.
 */
export interface NoteEvent {
  type: 'note';
  chatId: string;
  /** The system-row prefix: `cloud` renders the cloud row, `bot` a
   *  bot's lifecycle line (reset). */
  prefix: 'cloud' | 'bot';
  text: string;
  ts: number;
}

export interface ErrorEvent {
  type: 'error';
  chatId: string;
  message: string;
  /**
   * How loudly to surface this.
   *
   *  - 'notice' — an explained non-answer that is being retried
   *    automatically: overloaded, timed out, connection dropped, empty
   *    reply. A small grey line, erased once the retry succeeds.
   *  - 'warning' — nothing is broken, but the user has to know and
   *    probably has to wait or act: usage limit reached, quota
   *    exhausted, session needs re-authenticating. A yellow
   *    notification box. Retrying wouldn't help, so we don't.
   *  - 'error'  (default) — a genuine, UNEXPECTED fault. Red. If a
   *    condition is a normal part of using the product (running out of
   *    tokens is), it belongs in 'warning', not here.
   */
  level?: 'error' | 'warning' | 'notice';
  /** The turn failed because its Claude account is out of usage: replayed
   *  on the next account if there is one (claudeAuth.ts). */
  usageLimit?: boolean;
  /**
   * True when the turn produced NOTHING before failing — no text, no
   * tool calls, nothing persisted. That makes replaying the user's
   * message provably safe: there is no partial work to duplicate.
   * AgentHost uses it to silently retry instead of reporting, because
   * what the user wants is an answer, not an explanation.
   */
  retryable?: boolean;
  ts: number;
}

/**
 * Emitted when AgentHost has just inserted a complete row into the DB
 * outside the streaming-text flow (e.g. the user's own message). Lets the
 * renderer's useMessages append it without waiting for a refetch.
 */
export interface MessageAddedEvent {
  type: 'message-added';
  chatId: string;
  message: MessageRecord;
  ts: number;
}

/**
 * Emitted when the user's allow/deny on a permission card has been
 * recorded into the row's body. Renderer uses this to flip its in-memory
 * permission message from undecided → decided so the big card collapses.
 */
export interface PermissionDecidedEvent {
  type: 'permission-decided';
  chatId: string;
  permissionId: string;
  decision: PermissionDecision;
  ts: number;
}

/**
 * A chat record main changed on its own (not in answer to a renderer
 * call) — e.g. a cloud chat whose session id just arrived from the CLI.
 * Carries the whole fresh record so the renderer can swap it in.
 */
export interface ChatUpdatedEvent {
  type: 'chat-updated';
  chatId: string;
  chat: ChatRecord;
  ts: number;
}

/**
 * The set of chats changed from main's side — an agent created, closed or
 * reopened one through the popbot MCP tools. The renderer reloads its
 * list; the record itself rides on the next `chats.list()`.
 */
export interface ChatsChangedEvent {
  type: 'chats-changed';
  chatId: string;
  /** `liveness`: a closed chat's agent elsewhere started or stopped. */
  /** `relations`: who manages whom changed (the Make manager popup). */
  reason: 'created' | 'closed' | 'reopened' | 'liveness' | 'relations' | 'auto-continue';
  ts: number;
}

/**
 * An agent asks the app to show a message: the popbot go_to_message tool.
 * The renderer focuses the chat (reopening it from the archive if it has
 * to) and scrolls its transcript to the row — what the Search panel's
 * "Go to" does.
 */
export interface GoToMessageEvent {
  type: 'go-to-message';
  chatId: string;
  messageId: string;
  ts: number;
}

/**
 * A row AgentHost has removed from the transcript. Used for messages
 * that were only ever provisional — the "no response, retrying…" notice
 * is deleted the moment the retry produces a real reply, so a
 * successful recovery leaves no trace of the hiccup behind.
 */
export interface MessageRemovedEvent {
  type: 'message-removed';
  chatId: string;
  messageId: string;
  ts: number;
}

/**
 * The Claude account this chat runs on is out of usage (the CLI's rate
 * limit came back rejected, with no extra usage allowed): PopBot moves
 * every chat to the next account that has some (claudeAuth.ts).
 * `accountId` is the account the session was started on, when PopBot's;
 * `resetsAt` (ms) when the limit said.
 */
export interface UsageLimitEvent {
  type: 'usage-limit';
  chatId: string;
  accountId: string | null;
  resetsAt: number | null;
  limitType?: string;
  /** Only this model's limit on the account (Claude): its other models go on. */
  model?: 'fable' | 'opus' | 'sonnet';
  ts: number;
}

/** A chat's history was cleared (ipc/clearChat.ts): the chat log empties. */
export interface MessagesClearedEvent {
  type: 'messages-cleared';
  chatId: string;
  ts: number;
}

export type AgentEvent =
  | MessageStartEvent
  | TextDeltaEvent
  | ToolUseEvent
  | ToolResultEvent
  | PermissionRequestEvent
  | PermissionDecidedEvent
  | MessageEndEvent
  | MessageAddedEvent
  | MessageRemovedEvent
  | MessagesClearedEvent
  | UsageLimitEvent
  | ChatUpdatedEvent
  | ChatsChangedEvent
  | GoToMessageEvent
  | TurnStartEvent
  | TurnSteeredEvent
  | SessionStatusEvent
  | UsageEvent
  | CompactionEvent
  | NoteEvent
  | ErrorEvent;

/**
 * User decision on a permission prompt. The scope determines whether
 * we also persist a rule that auto-resolves matching future prompts:
 *   - `allow` / `deny`           — once, no rule stored
 *   - `allow-chat`               — allow rule stored on the chat record
 *   - `allow-everywhere` / `deny-everywhere` — rule stored in global settings
 *
 * Asymmetric on purpose: we expose three allow scopes (once / chat / global)
 * because "trust this tool here but not elsewhere" is a real workflow,
 * but we only expose two deny scopes (once / global). A per-chat deny
 * is rarely useful — if you don't trust a tool at all, you want it off
 * everywhere; if you do trust it, you decide per-call.
 *
 * `allow-mcp-server` is offered only for MCP tools: it stores a global
 * `mcp__<server>__*` wildcard rule so the ENTIRE MCP server is allowed and
 * never prompts again (one grant instead of once-per-tool).
 */
export type PermissionDecision =
  | 'allow'
  | 'allow-chat'
  | 'allow-everywhere'
  | 'allow-mcp-server'
  | 'deny'
  | 'deny-everywhere';

/** Stored permission rule. `tool` is an exact tool name OR a trailing-`*`
 *  wildcard prefix (e.g. `mcp__unrealEditor__*` matches every tool from that
 *  MCP server; `mcp__*` matches every MCP tool). */
export interface PermissionRule {
  tool: string;
  action: 'allow' | 'deny';
}

/** Does a permission rule's `tool` pattern match a concrete tool name? Exact
 *  match, or a trailing-`*` prefix match. */
export function permissionRuleMatches(pattern: string, toolName: string): boolean {
  if (pattern.endsWith('*')) return toolName.startsWith(pattern.slice(0, -1));
  return pattern === toolName;
}

/** Resolve a tool against a rule list. A DENY that matches always wins over an
 *  ALLOW (fail-safe), and a more specific (longer) pattern wins over a broader
 *  one at the same action. Returns null when no rule matches. */
export function resolvePermissionRules(
  rules: readonly PermissionRule[],
  toolName: string,
): 'allow' | 'deny' | null {
  let best: PermissionRule | null = null;
  for (const r of rules) {
    if (!permissionRuleMatches(r.tool, toolName)) continue;
    // Prefer a deny; among same action prefer the longer (more specific) pattern.
    if (
      !best ||
      (r.action === 'deny' && best.action !== 'deny') ||
      (r.action === best.action && r.tool.length > best.tool.length)
    ) {
      best = r;
    }
  }
  return best ? best.action : null;
}

/** True when a tool is an MCP tool (SDK namespaces them `mcp__<server>__<tool>`). */
export function isMcpTool(toolName: string): boolean {
  return toolName.startsWith('mcp__');
}

/** The MCP server portion of an MCP tool name, or null. `mcp__unrealEditor__x`
 *  → `unrealEditor`. Used to offer "allow all tools from this server". */
export function mcpServerOfTool(toolName: string): string | null {
  if (!isMcpTool(toolName)) return null;
  const rest = toolName.slice('mcp__'.length);
  const sep = rest.indexOf('__');
  return sep === -1 ? rest : rest.slice(0, sep);
}

/** The wildcard rule pattern that allows every tool from an MCP server. */
export function mcpServerWildcard(server: string): string {
  return `mcp__${server}__*`;
}
