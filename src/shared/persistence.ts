/**
 * Persistence-layer types shared between main and renderer. Mirrors the
 * SQLite row shapes so renderer code and main-side queries stay aligned.
 */

import type { ChatStatus } from './domain';
import type { SourceControlProviderId } from './sourceControl';

export const RAW_CHAT_REPO_ID = '__none__';

export type AgentBackendId = 'claude' | 'codex';

/**
 * The model pickers, in display order. Each provider's default comes
 * first, then the rest of the current line-up.
 *
 * Claude: Anthropic's current line-up only — Opus 5.5 (the default),
 * Sonnet 5.5, Haiku 5.5 and Fable 5.2. Each replaced an earlier version
 * of its own line (Opus 5, Sonnet 5, Fable 5.1), which upstream now calls
 * legacy; chats on those move up quietly (see {@link normalizeClaudeModel}).
 *
 * Codex: GPT-6.2 Sol (the default, and on the fast tier), GPT-6.1 Terra,
 * GPT-6 Luna, GPT-6.3 Astra. Each replaced an earlier version of its line;
 * chats on those move up quietly (see {@link normalizeCodexModel}). Astra
 * is the premium tier and deliberately NOT the default: a chat reaches it
 * only because the user picked Astra — then or on an earlier version.
 */
export const CLAUDE_MODELS = [
  'claude-opus-5-5',
  'claude-sonnet-5-5',
  'claude-haiku-5-5',
  'claude-fable-5-2',
] as const;
export const CODEX_MODELS = ['gpt-6.2-sol', 'gpt-6.2-sol-fast', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-6.3-astra'] as const;
export const DEFAULT_CLAUDE_MODEL = 'claude-opus-5-5' as const;
export const DEFAULT_CODEX_MODEL = 'gpt-6.2-sol' as const;
export const DEFAULT_CLAUDE_REASONING_EFFORT = 'high' as const;
export const DEFAULT_CODEX_REASONING_EFFORT = 'medium' as const;

/** `ultracode` is not an effort the API knows: it is Claude Code's
 *  session mode — xhigh effort plus standing dynamic-workflow
 *  orchestration (the agent fans work out to subagents). See
 *  {@link claudeSdkEffort}. */
export const CLAUDE_REASONING_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode'] as const;
/** Every rung any Codex model accepts; see {@link codexReasoningEffortsForModel}
 *  for the per-model subset. `none` is PopBot's name for the API's `minimal`. */
export const CODEX_REASONING_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;

export type ClaudeModelId = (typeof CLAUDE_MODELS)[number];
export type CodexModelId = (typeof CODEX_MODELS)[number];
export type ClaudeReasoningEffort = (typeof CLAUDE_REASONING_EFFORTS)[number];
export type CodexReasoningEffort = (typeof CODEX_REASONING_EFFORTS)[number];
export type AgentReasoningEffort = ClaudeReasoningEffort | CodexReasoningEffort;

/** Display names for the model pickers. Product names, not localized. */
export const CLAUDE_MODEL_LABELS: Record<ClaudeModelId, string> = {
  'claude-opus-5-5': 'Claude Opus 5.5',
  'claude-sonnet-5-5': 'Claude Sonnet 5.5',
  'claude-haiku-5-5': 'Claude Haiku 5.5',
  'claude-fable-5-2': 'Claude Fable 5.2',
};
export const CODEX_MODEL_LABELS: Record<CodexModelId, string> = {
  'gpt-6.2-sol': 'GPT-6.2 Sol',
  'gpt-6.2-sol-fast': 'GPT-6.2 Sol Fast',
  'gpt-6.1-terra': 'GPT-6.1 Terra',
  'gpt-6-luna': 'GPT-6 Luna',
  'gpt-6.3-astra': 'GPT-6.3 Astra',
};

/** Coerce a persisted/raw model string to a known Claude model, falling
 *  back to the default for unknown or legacy values. Single source of
 *  truth shared by the renderer create-config normalizers and the
 *  main-side row mappers.
 *
 *  Each Claude line — Opus, Sonnet, Haiku, Fable — supersedes itself:
 *  an earlier version (Opus 5 or 4.x, Sonnet 5, Fable 5.1 or 5, Haiku
 *  4.5) moves to its line's current model, quietly. Upstream keeps the
 *  older ones only as legacy and eventually retires them, and each
 *  successor costs the same or less than what it replaced. */
const CURRENT_IN_LINE: Array<[RegExp, ClaudeModelId]> = [
  [/^claude-opus-/, 'claude-opus-5-5'],
  [/^claude-sonnet-/, 'claude-sonnet-5-5'],
  [/^claude-haiku-/, 'claude-haiku-5-5'],
  [/^claude-fable-/, 'claude-fable-5-2'],
];

export function normalizeClaudeModel(value: string | null | undefined): ClaudeModelId {
  if (CLAUDE_MODELS.includes(value as ClaudeModelId)) return value as ClaudeModelId;
  if (typeof value === 'string') {
    for (const [line, current] of CURRENT_IN_LINE) if (line.test(value)) return current;
  }
  return DEFAULT_CLAUDE_MODEL;
}

/** Retired Codex models with no line of their own, mapped to the closest
 *  current tier: GPT-5.5 sat where Terra now sits. */
const RETIRED_CODEX_MODELS: Record<string, CodexModelId> = {
  'gpt-5.5': 'gpt-6.1-terra',
};

/** Each Codex line — Sol, Terra, Luna, Astra, and Sol on the fast tier —
 *  supersedes itself, like the Claude lines: an earlier version (GPT-6.1
 *  Sol, GPT-5.6 Terra, GPT-5.6 Luna, GPT-6 Astra, …) moves to its line's
 *  current model, quietly. Never across lines, so a chat only reaches
 *  Astra from an earlier Astra. A different tier on a line (a
 *  `-sol-pro`, say) matches none of them. */
const CODEX_CURRENT_IN_LINE: Array<[RegExp, CodexModelId]> = [
  [/^gpt-[0-9.]+-sol-fast$/, 'gpt-6.2-sol-fast'],
  [/^gpt-[0-9.]+-sol$/, 'gpt-6.2-sol'],
  [/^gpt-[0-9.]+-terra$/, 'gpt-6.1-terra'],
  [/^gpt-[0-9.]+-luna$/, 'gpt-6-luna'],
  [/^gpt-[0-9.]+-astra$/, 'gpt-6.3-astra'],
];

/** Codex counterpart of {@link normalizeClaudeModel}. */
export function normalizeCodexModel(value: string | null | undefined): CodexModelId {
  if (CODEX_MODELS.includes(value as CodexModelId)) return value as CodexModelId;
  if (typeof value === 'string') {
    if (value in RETIRED_CODEX_MODELS) return RETIRED_CODEX_MODELS[value];
    for (const [line, current] of CODEX_CURRENT_IN_LINE) if (line.test(value)) return current;
  }
  return DEFAULT_CODEX_MODEL;
}

/**
 * PopBot model ids that are a Codex model run on its fast service tier —
 * what Codex's `/fast` switches on: `service_tier = "priority"`, about 2x
 * the speed for more usage. A picker entry of its own, and opt-in: no
 * chat moves to one unless someone picks it.
 */
const CODEX_FAST_MODELS: Partial<Record<CodexModelId, string>> = {
  'gpt-6.2-sol-fast': 'gpt-6.2-sol',
};

/** What Codex is asked for: the model, and the service tier when it is a
 *  fast entry (null: the account's default tier). */
export function codexWireModel(model: CodexModelId | string): { model: string; serviceTier: 'priority' | null } {
  const base = CODEX_FAST_MODELS[model as CodexModelId];
  return base ? { model: base, serviceTier: 'priority' } : { model, serviceTier: null };
}

/** Reasoning efforts PopBot offers for each Codex model.
 *
 *  - The floor is `low` everywhere. `none` (the API's `minimal`) is gone
 *    from every model in this catalog, so a saved `none` moves up to
 *    `low` (see {@link closestReasoningEffort}).
 *  - The ceiling. `ultra` — maximum reasoning plus automatic task
 *    delegation — is the highest option we offer on Sol, Terra and Astra; Luna caps at
 *    `max`.
 *
 *  Claude models all take the full {@link CLAUDE_REASONING_EFFORTS} ladder. */
const CODEX_MODEL_REASONING_EFFORTS: Record<CodexModelId, readonly CodexReasoningEffort[]> = {
  'gpt-6.2-sol': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  'gpt-6.2-sol-fast': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  'gpt-6.1-terra': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  'gpt-6-luna': ['low', 'medium', 'high', 'xhigh', 'max'],
  'gpt-6.3-astra': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
};

export function codexReasoningEffortsForModel(
  model: CodexModelId | string | null | undefined,
): readonly CodexReasoningEffort[] {
  return CODEX_MODEL_REASONING_EFFORTS[normalizeCodexModel(model)];
}

const REASONING_EFFORT_RANK: Record<AgentReasoningEffort, number> = {
  none: 0,
  low: 1,
  medium: 2,
  high: 3,
  xhigh: 4,
  max: 5,
  ultra: 6,
  // Runs at xhigh: Codex has nothing like it, so it maps to xhigh there.
  ultracode: 4,
};

/** What the Claude SDK is asked for: the API effort, and whether the
 *  session runs in ultracode (xhigh effort plus workflows). */
export function claudeSdkEffort(effort: ClaudeReasoningEffort): { effort: Exclude<ClaudeReasoningEffort, 'ultracode'>; ultracode: boolean } {
  return effort === 'ultracode' ? { effort: 'xhigh', ultracode: true } : { effort, ultracode: false };
}

export function closestReasoningEffort<T extends AgentReasoningEffort>(
  value: string | null | undefined,
  options: readonly T[],
  fallback: T,
): T {
  if (value && options.includes(value as T)) return value as T;
  if (!value) return fallback;
  const target = REASONING_EFFORT_RANK[value as AgentReasoningEffort];
  if (target === undefined) return fallback;
  return options.reduce<T>((best, item) => {
    const bestDelta = Math.abs(REASONING_EFFORT_RANK[best] - target);
    const itemDelta = Math.abs(REASONING_EFFORT_RANK[item] - target);
    return itemDelta < bestDelta ? item : best;
  }, fallback);
}
/** Settings stored under the `agent.codex` key (Preferences ▸ Agents). */
export const CODEX_SETTINGS_KEY = 'agent.codex';

export interface CodexSettings {
  /**
   * Drive Codex through `codex app-server` instead of the exec SDK.
   *
   * The exec SDK takes one prompt and runs one turn, so a message sent
   * while Codex is working can only wait for that turn to end. The
   * app-server protocol can steer: the message is folded into the
   * running turn and the model sees it at its next step. It also reports
   * context usage and can compact on request.
   *
   * Opt-in: Codex labels app-server experimental, so the protocol can
   * move between CLI releases. Off means exactly the old behavior.
   */
  appServer?: boolean;
}

export function codexUsesAppServer(settings: CodexSettings | null | undefined): boolean {
  return settings?.appServer === true;
}

/** Settings stored under `agent.mcp` (Preferences ▸ Agents). */
export const POPBOT_MCP_SETTINGS_KEY = 'agent.mcp';

export interface PopbotMcpSettings {
  /**
   * Hand every chat's agent a `popbot` MCP server (list / create / close /
   * reopen chats, message other chats, start reviews and ticket chats,
   * read and search transcripts). On by default; applies from each
   * chat's next agent session.
   */
  enabled?: boolean;
}

export function popbotMcpEnabled(settings: PopbotMcpSettings | null | undefined): boolean {
  return settings?.enabled !== false;
}

export type ChatType = 'lite' | 'client_test' | 'server_test';
export type ChatMode = 'interactive' | 'autonomous';

/** Settings stored under `agent.cloud` (Preferences ▸ Agents ▸ Cloud chats). */
export const CLOUD_SETTINGS_KEY = 'agent.cloud';
/** Main-only cache of the cloud resources PopBot created (environment,
 *  agents per model). Kept apart from the user-edited settings so a
 *  Preferences save can never clobber it. */
export const CLOUD_CACHE_SETTINGS_KEY = 'agent.cloud.cache';

export interface CloudSettings {
  /** Anthropic API key (Console billing). Falls back to the
   *  ANTHROPIC_API_KEY environment variable when empty. */
  apiKey?: string;
  /** GitHub token the sandbox clones with. Falls back to `gh auth token`
   *  when empty. */
  githubToken?: string;
  /** The Console workspace (`wrkspc_…`) Managed Agents resources live
   *  in. Needed only for a key that is not scoped to a workspace (an
   *  organization key): the API then asks for it by name. Falls back
   *  to ANTHROPIC_WORKSPACE_ID. */
  workspaceId?: string;
}

export interface CloudCache {
  /** The one cloud environment every PopBot session runs in. */
  environmentId?: string;
  /** Agent per model + effort, keyed `${model}|${effort}`. */
  agents?: Record<string, { id: string; version: number }>;
}

/**
 * A chat that runs on Anthropic Managed Agents (an API-key session in an
 * Anthropic cloud sandbox) instead of a local CLI. The session keeps
 * running after PopBot quits; PopBot streams its events into the chat
 * whenever it is open and lists what it missed on reattach.
 * `sessionId` is null until the first message creates the session.
 */
/**
 * A PopBot host: another box running `popbot-host`, which runs the
 * agent CLIs in its own checkouts for chats whose transcript, search
 * and settings stay in this desktop's database. The list lives in the
 * `hosts` table (Preferences ▸ Hosts).
 */
export interface HostRecord {
  shareAccounts?: Partial<Record<'claude' | 'codex', { ids: string[]; activeId: string }>>;
  id: string;
  /** Shown in the picker and on the chat's chip. */
  name: string;
  /** `http://127.0.0.1:7677` for the local daemon or an SSH tunnel. */
  url: string;
  /** Bearer token from the host's config. */
  token: string;
  createdAt: number;
}

/** Where a chat runs when it runs on a host — see {@link HostRecord}. */
export interface HostChatInfo {
  hostId: string;
  /** The host's name when the chat was made, for a chip that outlives
   *  the host record. */
  hostName: string;
  /** A repository id on the host, or null for a scratch folder there. */
  repoId: string | null;
  /** What the chat asked the host for: a scratch folder, the repo
   *  root, or a worktree on its branch (a slot or an ephemeral one,
   *  as the host's repo is configured). */
  kind: 'scratch' | 'root' | 'worktree';
  /** The chat's worktree branch on the host; null runs at the repo root. */
  branch: string | null;
  baseBranch: string | null;
  /** The slot the host gave the chat (slot-pool repos), once spawned or
   *  made at creation; null before that, for ephemeral worktrees, and
   *  after the host released it. */
  slotId: number | null;
  /** The host repo's slot prefix, for the `prefix-N` pill. */
  slotPrefix: string | null;
  /** The directory the agent runs in on the host, once it has spawned. */
  cwd: string | null;
  /** The last frame of the host's event log applied to the transcript;
   *  a reconnect asks for what came after it. */
  lastSeq: number;
  /** This chat is a bot's (see HostBot): its host drives it, it lives
   *  in the Bots tab, and closing it only stops showing it. */
  botId?: string | null;
  /** The bot's picture (a data: URL), copied from its host so the chat
   *  wears it even while the host is off. */
  botAvatar?: string | null;
}

export interface CloudChatInfo {
  provider: 'anthropic';
  /** `sesn_…` — the Managed Agents session. */
  sessionId: string | null;
  /** Reserved (no web UI for a session today); kept for the schema. */
  url: string | null;
  /** When the session was created, or null before that. */
  startedAt: number | null;
  /** Newest session event applied to the transcript, so a reattach
   *  replays only what came after it. */
  lastEventId?: string | null;
  /** Where the chat's repository is cloned in the sandbox, e.g.
   *  `/workspace/my-app`; null when the chat has no repository. */
  mountPath?: string | null;
  /** The branch the sandbox checked out (and pushes to); null without
   *  a repository. */
  branch?: string | null;
  /** The session ended (terminated, archived, deleted): the next message
   *  starts a new one, primed with the conversation so far. */
  ended?: boolean;
}

export interface ChatRecord {
  id: string;
  name: string;
  /** Linear ticket key (e.g. ENG-20512) */
  ticket: string | null;
  /** GitHub PR number */
  pr: number | null;
  /** Canonical review URL captured when the chat is created or first
   * resolved. Persisted so the PR chip never depends on a live gh poll. */
  prUrl: string | null;
  /** Review chats: the login of the person whose PR (or Swarm review)
   *  this is — the GitHub login for git, the Perforce user for Swarm.
   *  Their avatar stands in for the repo dot on the thumbnail and in
   *  the chat list so reviews are easy to spot. Null for other chats. */
  prAuthor: string | null;
  branch: string | null;
  type: ChatType;
  mode: ChatMode;
  agent: AgentBackendId;
  status: ChatStatus;
  /** Most recent agent prose, cached for thumbnail rendering. */
  snippet: string;
  tokensUsed: number;
  tokensBudget: number;
  /** 1-based slot index allocated to this chat, or null. Slots are
   *  drawn from a fixed pool whose size is set in Preferences. The
   *  slot is freed when the chat is closed or deleted. */
  slotId: number | null;
  /** Absolute path of the git worktree backing this chat, or null. We
   *  store the resolved path so cleanup still works after the user
   *  changes their worktrees directory in Preferences. */
  worktreePath: string | null;
  /** Perforce only: the changelist whose SHELF holds this chat's work while
   *  closed. Slots are per-slot p4 clients, so a pending changelist is
   *  slot-local; the server-side shelf (tracked here) is what survives a
   *  reopen on a different slot — unshelved into a fresh CL there. Null for
   *  git chats and any chat with no shelved work. */
  p4ShelfCl: number | null;
  /** ID of the repo this chat lives in. Defaults to `'app'` for
   *  pre-multi-repo rows. Raw chats use {@link RAW_CHAT_REPO_ID} and
   *  deliberately do not join to a repo row. */
  repoId: string;
  /** Denormalized from `repos.color` at query time. Convenience field
   *  for the slot-pip / chat-header rendering — saves the renderer a
   *  separate repos lookup per chat. */
  repoColor: string | null;
  /** Denormalized from `repos.mode` at query time. Determines whether
   *  the chat's slot pip renders filled (slots) or outlined (ephemeral
   *  worktree). */
  repoMode: RepoWorktreeMode | null;
  /** Denormalized from `repos.scm` at query time so the renderer can route
   *  the source-control panel to the right provider (git → GitPanel,
   *  perforce → P4Panel) without a separate repos lookup. */
  repoScm: SourceControlProviderId | null;
  /** Denormalized from `repos.slot_prefix` at query time. Lets the
   *  chat-header slot pill render `${prefix}-${slotId}` (e.g. `ops-4`)
   *  directly from the repo's configured prefix, without relying on
   *  the stored `worktreePath` basename — which may be stale from
   *  before the per-repo path resolver landed. */
  repoSlotPrefix: string | null;
  /** Denormalized from `repos.repo_path` at query time — the folder a
   *  worktree-less chat (repo root, cloud) runs from. */
  repoPath: string | null;
  /** Set when this chat is a cloud chat — see {@link CloudChatInfo}. */
  cloud: CloudChatInfo | null;
  /** Set when this chat runs on a host — see {@link HostChatInfo}. */
  host: HostChatInfo | null;
  /** A closed chat whose agent is still up elsewhere — a session on its
   *  host (from the last look there) or a cloud session not shut down —
   *  and whether it is mid-turn. Set on the closed list only. */
  liveElsewhere?: { state: 'running' | 'live'; where: 'host' | 'cloud' };
  /** Claude SDK session UUID, captured on first message. Passed back
   *  as `resume` so the agent keeps conversation history across opens. */
  sessionId: string | null;
  /** Codex thread UUID. Kept separate from Claude's session id so a
   *  chat can switch backends without overwriting the other backend's
   *  native resume handle. */
  codexThreadId: string | null;
  /** Newest shared-transcript message absorbed by each provider's native
   * conversation. They advance independently so switching providers can replay
   * only the turns that provider missed. */
  claudeContextAt: number;
  codexContextAt: number;
  /** Provider model + effort settings are stored independently so a
   *  chat can switch agents without forgetting the other provider's
   *  preferred setting. */
  claudeModel: ClaudeModelId;
  claudeReasoningEffort: ClaudeReasoningEffort;
  codexModel: CodexModelId;
  codexReasoningEffort: CodexReasoningEffort;
  /** Per-chat permission rules. Auto-resolves matching `canUseTool`
   *  prompts without user interaction. Rules from this list win over
   *  global rules from settings (so a chat can locally override a
   *  global allow with a deny, or vice-versa). */
  permissionRules: PermissionRule[];
  createdAt: number;
  lastActiveAt: number;
}

/** Tool-name based permission rule. v1 — no command-pattern matching. */
export interface PermissionRule {
  tool: string;
  action: 'allow' | 'deny';
}

/** Worktree management mode for a repo.
 *  - `slots`: pre-allocated pool of N parking-branch worktrees that
 *    chats borrow and return. Worktree paths are stable across opens.
 *  - `ephemeral`: each chat gets its own short-lived worktree, created
 *    on open and removed on close. No parking branches. */
export type RepoWorktreeMode = 'slots' | 'ephemeral';

/**
 * Per-repo Perforce configuration — present only when `scm === 'perforce'`.
 * Slots for a Perforce repo are shado differencing clones off a frozen
 * VHDX base; each slot becomes its own P4 client flushed to
 * `baseChangelist` (0-byte have-list update — see the shado+P4 design).
 */
export interface PerforceRepoConfig {
  /** P4PORT, e.g. "ssl:host:1666". */
  port: string;
  /** P4USER. */
  user: string;
  /** Depot path this repo maps, e.g. "//depot/PopBotGame". */
  depotPath: string;
  /** The user's main workspace client at add-time. Its view holds the full
   *  (possibly aggregate) include list used to scope "recent changes" — the
   *  per-slot clients only map the single base depot path. */
  mainClient?: string;
  /** shado base (project) name — the frozen VHDX base backing the slots. */
  shadoBase: string;
  /** Changelist the shado base was synced to; slots `p4 flush @baseChangelist`. */
  baseChangelist: number;
  /** Subpath under the workspace/slot root where the AGENT starts (its cwd),
   *  as a forward-slashed relative path. The depot maps under a subfolder of
   *  the mount root (the view puts //depot/PopBotGame at `<root>/depot/
   *  PopBotGame`), so the agent — and repo-committed `.claude/skills` — live in
   *  a child dir, not the mount root. Blank/undefined → the mount root itself.
   *  p4 operations still use the mount root (that's where `.p4config` lives). */
  agentCwd?: string;
}

/**
 * A source repository popbot can run chats against. Each repo picks one
 * worktree mode (`slots` or `ephemeral`) at creation. Mode determines
 * how `chats:create`, `chats:reopen`, and `chats:close` allocate and
 * tear down the chat's worktree — see `RepoWorktreeMode`.
 */
export interface RepoRecord {
  /** Stable identifier — also the folder segment in slot worktree paths
   *  (`<workspaces>/<id>/<slotPrefix>-N`) and the prefix on parking
   *  branches. Lowercase, filesystem-safe. */
  id: string;
  /** Absolute path to the source clone. */
  repoPath: string;
  /** Slot-pill background color for chats in this repo. Any CSS color. */
  color: string;
  /** Folder + parking-branch prefix per slot. Defaults to `slot`.
   *  Unused when `mode === 'ephemeral'`. */
  slotPrefix: string;
  /** Base branch new chats fork from when no explicit base picked. */
  defaultBase: string;
  /** Concurrent-slot capacity for this repo. Per-repo because each
   *  repo has its own Unity / build cost profile and you may want to
   *  budget them independently. Unused when `mode === 'ephemeral'`. */
  slotCount: number;
  /** See {@link RepoWorktreeMode}. Defaults to `slots` for back-compat. */
  mode: RepoWorktreeMode;
  /** Which source-control provider backs this repo. Optional for
   *  back-compat — repos created before multi-SCM support are git.
   *  See {@link SourceControlProviderId}. */
  scm?: SourceControlProviderId;
  /** Perforce configuration when `scm === 'perforce'`; absent for git. */
  p4?: PerforceRepoConfig;
  createdAt: number;
  updatedAt: number;
}

export type MessageKind =
  | 'text'        // Free-form prose from agent or user.
  | 'tool'        // Tool invocation (name, args, optional result).
  | 'permission'  // canUseTool permission request, with decision.
  | 'system';     // App-emitted notes (errors, lifecycle markers).

export type MessageRole = 'user' | 'agent' | 'system';

/**
 * Body shape varies by `kind`. We persist as a JSON blob and let the
 * renderer dispatch on `kind` for rendering.
 *
 * - text:       { text: string }
 * - tool:       { toolUseId, name, args, result?, isError? }
 * - permission: { permissionId, tool, args, reason?, decision?: PermissionDecision }
 * - system:     { text: string }
 */
export interface MessageRecord {
  id: string;
  chatId: string;
  role: MessageRole;
  kind: MessageKind;
  /** JSON-encoded body; shape depends on `kind`. */
  body: string;
  createdAt: number;
  updatedAt: number;
}

export interface MessageBodyText {
  text: string;
  attachments?: ChatAttachment[];
  /** Set on a user-role row that another chat's agent sent through the
   *  popbot MCP server (send_to_chat): the chat shows it in a
   *  cross-agent box, not as this chat's user speaking. */
  from?: CrossChatOrigin;
}

/** Who sent a relayed message and whether they wait for the reply. */
export interface CrossChatOrigin {
  chatId: string;
  chatName: string;
  waiting: boolean;
  /** One line for the person reading the chat — what the message is
   *  ("Asking Joe if he has the file I need."). The row shows it, folded;
   *  the full message opens under it. Absent on older rows. */
  summary?: string;
  /** The sending agent's own name, when it has one ("Jim") — shown as the
   *  sender in place of its chat's name. */
  agentName?: string;
  /** A mailbox notice ("Freddy sent you a message"), sent to the agent as
   *  it is: it carries no message to attribute (src/main/mailbox/). */
  notice?: boolean;
  /** A chat's message to a bot that is not waiting carries a one-time
   *  id: the only way the bot can answer (its reply_to_chat tool takes
   *  the id, never a chat). Set on the row in the bot's chat. */
  replyId?: string;
  /** When that id was used; a second reply with it is refused. */
  repliedAt?: number;
}

export interface ChatAttachment {
  /** Stable id generated when the file is picked. */
  id: string;
  /** Absolute path PopBot should open/read. After send this points at
   *  PopBot's retained copy under app userData. */
  path: string;
  /** Original source path, retained for debugging/user context. */
  originalPath?: string;
  /** Basename shown in pending chips and chat history. */
  name: string;
  sizeBytes: number;
  isImage: boolean;
  storedAt?: number;
  expiresAt?: number;
}

/** Retained chat attachments are copied into PopBot's userData store and
 *  swept after this many days. Configurable in Preferences → Runtime. */
/**
 * Tool-result retention. Old `tool` messages keep their call and a
 * readable head of their output; the rest is dropped by a daily sweep.
 *
 * This is the main defence against unbounded database growth. Measured
 * on a real install: 177,290 `tool` rows held 1.44 GB, 1.27 GB of it in
 * `result`, and because the FTS trigger indexes that field it was stored
 * twice more in the search index.
 */
export interface ToolRetentionSettings {
  /** Days before a tool result is shortened. */
  resultTtlDays?: number;
  /** False keeps every byte forever. */
  pruneResults?: boolean;
}

export const DEFAULT_TOOL_RESULT_TTL_DAYS = 20;
export const TOOL_RESULT_TTL_DAYS_MIN = 1;
export const TOOL_RESULT_TTL_DAYS_MAX = 3650;

export function clampToolResultTtlDays(days: number | undefined | null): number {
  if (typeof days !== 'number' || !Number.isFinite(days)) return DEFAULT_TOOL_RESULT_TTL_DAYS;
  const n = Math.floor(days);
  if (!n) return DEFAULT_TOOL_RESULT_TTL_DAYS;
  return Math.max(TOOL_RESULT_TTL_DAYS_MIN, Math.min(TOOL_RESULT_TTL_DAYS_MAX, n));
}

export const ATTACHMENT_TTL_DAYS_DEFAULT = 60;
export const ATTACHMENT_TTL_DAYS_MIN = 1;
export const ATTACHMENT_TTL_DAYS_MAX = 365;

/** Settings stored under the `attachments` key. */
export interface AttachmentsSettings {
  /** Days to keep retained attachments before the startup prune deletes
   *  them. Clamped to [MIN, MAX]; undefined → DEFAULT. */
  ttlDays?: number;
}

/** Coerce a stored/typed TTL into a safe day count. Non-finite or
 *  out-of-range values fall back to the default / nearest bound. */
export function clampAttachmentTtlDays(days: number | undefined | null): number {
  if (typeof days !== 'number' || !Number.isFinite(days)) return ATTACHMENT_TTL_DAYS_DEFAULT;
  return Math.min(ATTACHMENT_TTL_DAYS_MAX, Math.max(ATTACHMENT_TTL_DAYS_MIN, Math.round(days)));
}

/** Max changed files rendered in the source-control change view before the
 *  list is capped (and a "showing N of M" row is shown). Guards the panel
 *  against pathological changesets — a Perforce slot off a huge depot can
 *  open tens of thousands of files. Configurable in Preferences → Source
 *  Control. Applies to git and Perforce alike (capped in the SCM IPC layer). */
export const MAX_CHANGED_FILES_DEFAULT = 500;
export const MAX_CHANGED_FILES_MIN = 50;
export const MAX_CHANGED_FILES_MAX = 10000;

/** Settings stored under the `sourceControl` key. */
export interface SourceControlSettings {
  /** Max changed files shown in the change view. Clamped to [MIN, MAX];
   *  undefined → DEFAULT. */
  maxChangedFiles?: number;
}

/** Coerce a stored/typed cap into a safe file count. Non-finite or
 *  out-of-range values fall back to the default / nearest bound. */
export function clampMaxChangedFiles(n: number | undefined | null): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) return MAX_CHANGED_FILES_DEFAULT;
  return Math.min(MAX_CHANGED_FILES_MAX, Math.max(MAX_CHANGED_FILES_MIN, Math.round(n)));
}

/** Parallel file-transfer threads for p4 submit/sync — the lever that
 *  matters for large game assets over a high-latency link. */
export const P4_PARALLEL_THREADS_DEFAULT = 4;
export const P4_PARALLEL_THREADS_MIN = 1;
export const P4_PARALLEL_THREADS_MAX = 16;

export function clampP4ParallelThreads(n: number | undefined | null): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) return P4_PARALLEL_THREADS_DEFAULT;
  return Math.min(P4_PARALLEL_THREADS_MAX, Math.max(P4_PARALLEL_THREADS_MIN, Math.round(n)));
}

/** App-global Perforce settings, stored under the `perforce` key. Per-repo
 *  connection details live on RepoRecord.p4; these are defaults + behavior. */
export interface PerforceSettings {
  /** Path to the p4 executable. Blank → resolve `p4` on PATH. */
  p4Path?: string;
  /** Default P4PORT to pre-fill the Add Repository flow. */
  defaultPort?: string;
  /** Default P4USER to pre-fill the Add Repository flow. */
  defaultUser?: string;
  /** Parallel transfer threads for submit (1 = off). Clamped. */
  parallelThreads?: number;
  /** Revert files the agent opened but left byte-identical, before submit,
   *  so the watcher's auto-edits don't create no-op revisions. Default on. */
  revertUnchanged?: boolean;
  /** P4CHARSET for the connection. ONLY set this for a unicode-enabled server
   *  (e.g. 'utf8') — a non-unicode server REJECTS any charset. Blank/'none' =
   *  unset (the correct value for a non-unicode server). When blank, P4CHARSET
   *  is still inherited from the environment/P4CONFIG if present. */
  charset?: string;
  /** How often the Reviews panel polls Helix Swarm, in ms. Independent of the
   *  GitHub poll rate. Clamped to a floor (>=30s) so a shared p4d isn't
   *  hammered; blank → a conservative default. */
  reviewPollIntervalMs?: number;
}

export interface MessageBodyTool {
  toolUseId: string;
  name: string;
  args: Record<string, unknown>;
  result?: string;
  isError?: boolean;
}

export interface MessageBodyPermission {
  permissionId: string;
  tool: string;
  args: Record<string, unknown>;
  reason?: string;
  decision?:
    | 'allow' | 'allow-chat' | 'allow-everywhere' | 'allow-mcp-server'
    | 'deny'  | 'deny-everywhere';
}

export interface MessageBodySystem {
  text: string;
}
