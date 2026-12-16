/**
 * IPC channel names and request/response payload types shared between
 * the Electron main process and the renderer.
 *
 * Keep this file pure types + string constants. No runtime logic.
 *
 * Naming convention: `pb:<subsystem>:<action>`.
 */

import type { AgentEvent, PermissionDecision } from './agent';
import type {
  GitCommitInput,
  GitCommitResult,
  GitDetectPrResult,
  GitDiffInput,
  GitDiffResultOrErr,
  GitFilesInCommitInput,
  GitFilesInCommitResult,
  GitRevertInput,
  GitRevertResult,
  GitStatusResultOrErr,
  GitBaseBranchesResult,
} from './git';
import type {
  LinearIssueDto,
  LinearProjectDto,
  LinearTestResult,
  LinearWorkflowStateDto,
} from './linear';
import type {
  NotificationRecord,
  NotifyInput,
} from './notifications';
import type {
  GetReviewResult,
  ListRecentReviewsResult,
  ListReviewsResult,
  ReviewProviderInfo,
} from './reviews';
import type { GithubTestResult, JiraSettings } from './ticketProvider';
import type { GameEngineId } from './gameEngine';
import type { SentryTestResult } from './sentry';
import type { SlackTestResult } from './slack';
import type { UpdateInfo, UpdateCheckResult, UpdateProgress, UpdateReady } from './updates';
import type {
  AgentBackendId,
  ChatRecord,
  ClaudeModelId,
  ClaudeReasoningEffort,
  CodexModelId,
  CodexReasoningEffort,
  ChatAttachment,
  HostRecord,
  MessageRecord,
  PerforceRepoConfig,
  RepoRecord,
  RepoWorktreeMode,
  MessageKind,
  MessageRole,
} from './persistence';
import type { SourceControlProviderId } from './sourceControl';
import type { HostBotInfo, HostBotInput, HostInfo, HostRepo, HostSlotsInfo, HostWorkspaceKind } from './hostProtocol';

export const IpcChannel = {
  AppGetVersion: 'pb:app:get-version',

  ChatsList: 'pb:chats:list',
  ChatsListClosed: 'pb:chats:list-closed',
  ChatsCreate: 'pb:chats:create',
  ChatsClose: 'pb:chats:close',
  ChatsReopen: 'pb:chats:reopen',
  ChatsDelete: 'pb:chats:delete',
  ChatsSearch: 'pb:chats:search',
  /** Full-text search over transcripts — the Search panel. */
  ChatsSearchTranscripts: 'pb:chats:search-transcripts',
  /** The tickets, PRs and chat names the database knows — for the
   *  Search panel's autocomplete of ticket: / cr: / chat: values. */
  ChatsListRefs: 'pb:chats:list-refs',
  ChatsAttachSlot: 'pb:chats:attach-slot',
  ChatsClosePrep: 'pb:chats:close-prep',
  /** Persist a drag-and-drop arrangement of the open chats. */
  ChatsReorder: 'pb:chats:reorder',
  /** Rename a chat (click on the column title). */
  ChatsRename: 'pb:chats:rename',
  /** Fork a chat: a new chat with the conversation so far, the agent's
   *  forked native session, and its own workspace. */
  ChatsFork: 'pb:chats:fork',
  MessagesList: 'pb:messages:list',
  /** Who manages whom (the Make manager popup). */
  ChatsGetManages: 'pb:chats:get-manages',
  ChatsSetManages: 'pb:chats:set-manages',
  /** Auto-continue modes (forever / until complete), per chat. */
  ChatsGetAutoContinue: 'pb:chats:get-auto-continue',
  ChatsSetAutoContinue: 'pb:chats:set-auto-continue',
  /** The page of history above what a chat view has loaded. */
  MessagesListBefore: 'pb:messages:list-before',

  /** Renderer → diagnostic log (fire-and-forget): a line in the same
   *  popbot-agent.log the main process writes, tagged `renderer.<tag>`. */
  DiagLog: 'pb:diag:log',
  SettingsGet: 'pb:settings:get',
  SettingsSet: 'pb:settings:set',
  SettingsGetAll: 'pb:settings:get-all',
  SettingsDelete: 'pb:settings:delete',

  LinearTest: 'pb:linear:test',
  LinearListIssues: 'pb:linear:list-issues',
  LinearListProjects: 'pb:linear:list-projects',
  /** Workflow states (statuses) for a team's issues — populates the
   *  per-issue status picker. */
  LinearListStates: 'pb:linear:list-states',
  /** Fetch one Linear issue by its identifier (e.g. ENG-12345).
   *  Used by the manual-pin flow on PanelA — the auto-list only covers
   *  the user's active assignments, so manually-added items go through
   *  this single-issue fetch instead. */
  LinearGetIssue: 'pb:linear:get-issue',
  /** Bulk pull of recent issues across the configured team (or all
   *  teams visible to the API key when none configured), regardless
   *  of assignee. Runs on refresh + initial load; the WorkItemSearch
   *  picker fuzzy-matches against this cache so searches don't hit
   *  the API per keystroke. Capped to a generous-but-bounded page. */
  LinearListRecent: 'pb:linear:list-recent',
  /** Move an issue to a new workflow state. */
  LinearSetIssueState: 'pb:linear:set-issue-state',
  /** Idempotently promote an issue to "In Progress" if it's currently
   *  in an upstream (backlog/triage/unstarted) state. No-op for
   *  started/completed/canceled states — fired right after a chat is
   *  spawned for the ticket so the workflow reflects active dev. */
  LinearPromoteIssue: 'pb:linear:promote-issue',

  /** Verify Jira Cloud credentials (base URL + email + API token) by
   *  hitting `myself`. Used by the Jira form's Save button. The other
   *  ticket data channels (list/get/states/transition/promote) are shared
   *  with Linear and routed by the `ticketSource` setting in main. */
  JiraTest: 'pb:jira:test',
  /** List Jira projects visible to the supplied draft credentials — feeds
   *  the project picker in the Jira Preferences form. */
  JiraListProjects: 'pb:jira:list-projects',

  /** Verify the `gh` CLI is installed + authenticated and report how many
   *  configured repos the Tickets queue will span. GitHub has no
   *  credentials to enter (it reuses the `gh` login), so this takes no
   *  args. The shared ticket-data channels (list/get/states/promote) are
   *  routed by the `ticketSource` setting in main. */
  GithubTest: 'pb:github:test',

  /** Pending PRs (review-requested:@me OR review:none) for the configured repo. */
  ReviewsList: 'pb:reviews:list',
  /** Fetch one PR by number from the configured repo. Used by the
   *  manual-pin flow on PanelA so PRs outside the auto-queue can be
   *  pinned + displayed. */
  ReviewsGetPr: 'pb:reviews:get-pr',
  /** Bulk pull of recent open PRs in the configured repo (no
   *  review-rule filtering). Runs on refresh; the WorkItemSearch
   *  picker fuzzy-matches against this cache. */
  ReviewsListRecent: 'pb:reviews:list-recent',
  /** The review-capable providers to poll (git PRs / perforce Swarm), each
   *  with its OWN poll interval so the panel polls them independently. */
  ReviewsProviders: 'pb:reviews:providers',
  /** Pending reviews for ONE provider — the per-provider poll path. */
  ReviewsListFor: 'pb:reviews:list-for',

  /** Find the 1-based line number of `needle` in a file, or null. */
  FilesLineOfText: 'pb:files:line-of-text',
  /** Open a native file picker for the chat input attach buttons.
   *  Returns the selected file's absolute path + metadata. */
  FilesPickAttachment: 'pb:files:pick-attachment',
  /** Save a pasted clipboard image to a temp file → attachment. */
  FilesSaveClipboardImage: 'pb:files:save-clipboard-image',
  /** Small data-URL thumbnail of an image file, for the composer chip. */
  FilesImageThumbnail: 'pb:files:image-thumbnail',
  /** Open a retained chat attachment in the OS default app. */
  FilesOpenAttachment: 'pb:files:open-attachment',
  /** Open a file referenced in chat in the configured external editor.
   *  Relative paths resolve against the chat's cwd. */
  FilesOpenInEditor: 'pb:files:open-in-editor',
  /** Reveal a path in Finder / Explorer. Directory opens; file opens
   *  its containing folder with the file selected. */
  FilesRevealInFolder: 'pb:files:reveal-in-folder',
  /** Open a native directory picker. Returns the absolute path or null
   *  on cancel. Used by the New Repo wizard to browse for the source
   *  clone instead of typing the path. */
  FilesPickDirectory: 'pb:files:pick-directory',

  /** Open / focus an external app for a slot's worktree. */
  AppsOpen: 'pb:apps:open',
  /** List installed Unity Editor versions found under Unity Hub. */
  UnityListVersions: 'pb:unity:list-versions',
  /** List currently-running Unity projects (project path + pid). */
  UnityRunningProjects: 'pb:unity:running-projects',
  /** List detected editor installs for a game engine (unity/unreal). */
  EngineListVersions: 'pb:engine:list-versions',
  /** Install the Unity editor script that puts the full project path in the
   *  Editor title bar (into a project's Assets/, so each slot's window is
   *  identifiable). */
  EngineInstallUnityTitleScript: 'pb:engine:install-unity-title-script',
  /** Detect which engine a chat's worktree is (root or child project folder). */
  AppsDetectEngine: 'pb:apps:detect-engine',
  /** Per-app status (terminal/editor/git/engines) for slot icon coloring. */
  AppsRunning: 'pb:apps:running',

  /** Working-tree status + recent commits for the focused chat's slot. */
  GitStatus: 'pb:git:status',
  /** Unified diff for one file (uncommitted, or scoped to a sha). */
  GitDiff: 'pb:git:diff',
  /** Stage selected paths and commit them with the supplied message. */
  GitCommit: 'pb:git:commit',
  /** Discard local changes for selected paths (delete if untracked). */
  GitRevert: 'pb:git:revert',
  /** Perforce: authenticate (mint a login ticket from a typed password). */
  P4Login: 'pb:p4:login',
  /** Perforce: ambient login status (machine `p4 set` conn, no repo) — used at
   *  startup and before Add-Repository folder detection. */
  P4LoginStatus: 'pb:p4:login-status',
  /** Perforce: log in the ambient connection from a typed password. */
  P4LoginAmbient: 'pb:p4:login-ambient',
  /** Perforce: act on an auto-muted spam folder (ignore / session / reconcile). */
  P4SpamAction: 'pb:p4:spam-action',
  /** Perforce: shelve checked files / unshelve / delete shelves. */
  GitShelve: 'pb:git:shelve',
  GitUnshelve: 'pb:git:unshelve',
  GitDeleteShelf: 'pb:git:delete-shelf',
  /** File list for an existing commit, used when browsing history. */
  GitFilesInCommit: 'pb:git:files-in-commit',
  /** Candidate PR base branches (develop + recent rc-1.*). */
  GitListBaseBranches: 'pb:git:list-target-branches',
  /** Detect an existing PR for the chat's branch via the `gh` CLI. */
  GitDetectPr: 'pb:git:detect-pr',
  /** Derive the branch-name username (settings override → gh login →
   *  git user.email/name → 'pop'). */
  GitUsername: 'pb:git:username',

  /** Open / re-attach the chat's persistent PTY. Returns the rolling
   *  output buffer to seed a freshly-mounted xterm. */
  TermOpen: 'pb:term:open',
  /** Write user input to a chat's PTY. */
  TermWrite: 'pb:term:write',
  /** Resize the PTY (cols × rows). */
  TermResize: 'pb:term:resize',
  /** Push channel — main → renderer. PTY output. */
  TermData: 'pb:term:data',

  /** Verify a Sentry token + org by hitting /organizations/{slug}/. */
  SentryTest: 'pb:sentry:test',
  /** Verify a Slack user token by hitting auth.test. */
  SlackTest: 'pb:slack:test',

  AgentSend: 'pb:agent:send',
  AgentStop: 'pb:agent:stop',
  /** End a chat's agent session wherever it runs — see agent.shutdown. */
  AgentShutdown: 'pb:agent:shutdown',
  /** Clear a chat's history and start its conversation over — see agent.clear. */
  AgentClear: 'pb:agent:clear',
  /** Compact the chat's agent context (summarize the transcript so far)
   *  — the composer's context gauge. Progress arrives as `compaction`
   *  agent events. */
  AgentCompact: 'pb:agent:compact',
  AgentConfigure: 'pb:agent:configure',
  AgentApprove: 'pb:agent:approve',
  /** Probe whether the claude / codex CLIs are installed + runnable.
   *  Powers the "what's online" readiness panel in the empty chat pane. */
  AgentBackendsStatus: 'pb:agent:backends-status',

  /** Quit the app — used by the custom titlebar app menu on Windows,
   *  where the native menu bar (with its Quit accelerator) is hidden. */
  AppQuit: 'pb:app:quit',
  /** Window / edit / view command dispatched by the custom menu bar
   *  (frameless Windows/Linux). One channel, action string — see
   *  {@link WinActionName}. Returns the maximized state for the
   *  maximize/is-maximized actions, otherwise void. */
  WinAction: 'pb:win:action',
  /** Push — main → renderer — when the window is (un)maximized, so the
   *  menu bar can swap its Maximize/Restore labels live. */
  WinMaximizeChanged: 'pb:win:maximize-changed',
  /** Manual session-recovery trigger from the chat's Retry button. */
  AgentRecover: 'pb:agent:recover',
  /** List on-disk Claude sessions for the chat's worktree — used by
   *  the "Try reconnect" picker in chat settings. */
  AgentListSessions: 'pb:agent:list-sessions',
  /** Pin the chosen session as this chat's resume target and force
   *  a re-spawn into it. */
  AgentSetSession: 'pb:agent:set-session',
  /** Verify a chat's pinned session_id JSONL still exists on disk.
   *  Called by the renderer when a chat column mounts so we can warn
   *  before the user sends and triggers a "no conversation found". */
  AgentValidateSession: 'pb:agent:validate-session',
  /** Recover from a context-loss event: spawn a fresh SDK session and
   *  prime it with the chat's existing transcript so the agent picks
   *  up where it left off without the original Claude session. */
  AgentRestartWithContext: 'pb:agent:restart-with-context',

  /** Push channel — main → renderer. */
  AgentEvent: 'pb:agent:event',

  /** Run the agent CLI's own sign-in (`claude auth login` / `codex
   *  login`) from inside the app; its output streams back on
   *  AuthLoginEvent and the pasted code goes in through AuthLoginInput. */
  AuthLoginStart: 'pb:auth:login-start',
  AuthLoginInput: 'pb:auth:login-input',
  AuthLoginCancel: 'pb:auth:login-cancel',
  /** Claude accounts (claudeAccounts.ts): list, add or re-token (each
   *  verified first), rename, remove, pick the active one. */
  ClaudeAccountsList: 'pb:claude-accounts:list',
  ClaudeAccountsAdd: 'pb:claude-accounts:add',
  ClaudeAccountsSetToken: 'pb:claude-accounts:set-token',
  ClaudeAccountsRename: 'pb:claude-accounts:rename',
  ClaudeAccountsRemove: 'pb:claude-accounts:remove',
  ClaudeAccountsSetActive: 'pb:claude-accounts:set-active',
  /** Pushed to every window when the accounts change (a save, a
   *  failover, a host's news): the fresh ClaudeAccountsState. */
  ClaudeAccountsChanged: 'pb:claude-accounts:changed',
  /** A sign-in PopBot runs itself (`claude setup-token`): start, type the
   *  code, cancel; progress arrives on ClaudeAccountsSignInEvent; the
   *  token it produces is saved with AddSignedIn / SetTokenSignedIn. */
  ClaudeAccountsSignInStart: 'pb:claude-accounts:sign-in-start',
  ClaudeAccountsSignInCode: 'pb:claude-accounts:sign-in-code',
  ClaudeAccountsSignInCancel: 'pb:claude-accounts:sign-in-cancel',
  ClaudeAccountsSignInEvent: 'pb:claude-accounts:sign-in-event',
  ClaudeAccountsAddSignedIn: 'pb:claude-accounts:add-signed-in',
  ClaudeAccountsSetTokenSignedIn: 'pb:claude-accounts:set-token-signed-in',
  /** Codex accounts (codexAccounts.ts): list, rename, remove, pick the
   *  active one. An account is only ever made by a ChatGPT sign-in PopBot
   *  runs itself: start, cancel; progress arrives on
   *  CodexAccountsSignInEvent; the sign-in it produces is saved with
   *  AddSignedIn (a new account) or RenewSignedIn (an account's new one). */
  CodexAccountsList: 'pb:codex-accounts:list',
  CodexAccountsRename: 'pb:codex-accounts:rename',
  CodexAccountsRemove: 'pb:codex-accounts:remove',
  CodexAccountsSetActive: 'pb:codex-accounts:set-active',
  /** Pushed to every window when the accounts change: the fresh CodexAccountsState. */
  CodexAccountsChanged: 'pb:codex-accounts:changed',
  CodexAccountsSignInStart: 'pb:codex-accounts:sign-in-start',
  CodexAccountsSignInCancel: 'pb:codex-accounts:sign-in-cancel',
  CodexAccountsSignInEvent: 'pb:codex-accounts:sign-in-event',
  CodexAccountsAddSignedIn: 'pb:codex-accounts:add-signed-in',
  CodexAccountsRenewSignedIn: 'pb:codex-accounts:renew-signed-in',
  AuthLoginEvent: 'pb:auth:login-event',

  /** Cloud chats (Anthropic Managed Agents): is the cloud set up, does
   *  a key work, pull the sandbox's commits into the local checkout. */
  CloudStatus: 'pb:cloud:status',
  CloudTestKey: 'pb:cloud:test-key',
  CloudPull: 'pb:cloud:pull',
  /** End the chat's cloud session on the server (interrupt, then archive). */
  CloudShutdown: 'pb:cloud:shutdown',

  /** Hosts (Preferences ▸ Hosts): other boxes running popbot-host that
   *  chats can run on. List / save / remove the records, probe one
   *  (info + repos), list a host repo's branches, and end a chat's
   *  session on its host. */
  HostsList: 'pb:hosts:list',
  HostsSave: 'pb:hosts:save',
  HostsRemove: 'pb:hosts:remove',
  HostsAccount: 'pb:hosts:account',
  HostsProbe: 'pb:hosts:probe',
  HostsBranches: 'pb:hosts:branches',
  HostsSlots: 'pb:hosts:slots',
  HostsSaveRepo: 'pb:hosts:save-repo',
  HostsRemoveRepo: 'pb:hosts:remove-repo',
  HostsShutdown: 'pb:hosts:shutdown',

  /** Bots (the Bots tab): chats a host runs on its own, woken by
   *  triggers. They live in each host's config; see src/host/bots.ts. */
  /** Move a chat to another machine — a host, or this computer. */
  ChatsMove: 'pb:chats:move',

  BotsList: 'pb:bots:list',
  BotsSave: 'pb:bots:save',
  BotsKill: 'pb:bots:kill',
  BotsAction: 'pb:bots:action',
  BotsOpen: 'pb:bots:open',

  /** Push channel — main → renderer. A newer release exists but can't be
   *  installed in-app (unsigned build / updater error) — surface a
   *  manual "Download" link to the release page. */
  UpdateAvailable: 'pb:updates:available',

  /** Push channel — main → renderer. electron-updater download progress
   *  (0–100). */
  UpdateProgress: 'pb:updates:progress',

  /** Push channel — main → renderer. An update finished downloading and
   *  is staged — the renderer offers "Restart to install". */
  UpdateDownloaded: 'pb:updates:downloaded',

  /** Quit and install the staged update (autoUpdater.quitAndInstall). */
  UpdatesInstall: 'pb:updates:install',

  /** Query the staged update, if any. Returns UpdateReady | null.
   *  `UpdateDownloaded` is a transient broadcast, so a renderer that
   *  mounted after it fired needs to ask rather than wait. */
  UpdatesGetStaged: 'pb:updates:get-staged',

  /** On-demand update check (About dialog). Returns UpdateCheckResult. */
  UpdatesCheck: 'pb:updates:check',

  /** Push channel — main → renderer. Open the About dialog (fired from
   *  the native macOS app menu). */
  ShowAbout: 'pb:app:show-about',

  /** Renderer → main. The UI language changed; main rebuilds the native
   *  app menu (macOS app menu / non-mac File menu) so its labels track
   *  the renderer's language without a restart. */
  LocaleChanged: 'pb:i18n:locale-changed',

  /** Multi-repo configuration. Each repo is either slot-pool or
   *  ephemeral; mode is set at create and is immutable thereafter
   *  (switching mode after chats exist would orphan their worktrees).
   *  Delete is unconditional but the renderer gates it behind a
   *  type-the-name confirm + a chat-count warning. */
  ReposList: 'pb:repos:list',
  ReposCreate: 'pb:repos:create',
  ReposUpdate: 'pb:repos:update',
  ReposDelete: 'pb:repos:delete',
  /** Slot repos whose VHDX clones are disconnected (reboot dropped mounts). */
  ReposDisconnectedSlots: 'pb:repos:disconnected-slots',
  /** User-clicked "Reconnect": re-attach all disconnected slot clones (1 UAC). */
  ReposReconnectSlots: 'pb:repos:reconnect-slots',
  /** Pre-flight for the delete-confirm UI: how many non-deleted chats
   *  reference this repo. Detached chats persist + reattach if a repo
   *  with the same id is later re-added. */
  ReposCountChats: 'pb:repos:count-chats',
  /** Detect which SCM (git | perforce) backs a picked folder, so the Add
   *  Repository flow can infer the provider instead of asking. Null when
   *  undetected (UI falls back to a manual picker). */
  ReposDetectScm: 'pb:repos:detect-scm',
  /** Pull the connection + depot mapping + synced changelist from the P4
   *  client workspace rooted at a folder, so the Add-Repository flow can
   *  auto-fill (read-only) instead of asking the user to retype. */
  ReposDetectP4Workspace: 'pb:repos:detect-p4-workspace',
  /** Configure Slots flow — used by both the New Repo wizard's final
   *  step and the Edit Repo "Resize slots" button. The flow is
   *  per-slot so the renderer can render real progress; this set of
   *  channels is the building block. */
  ReposListSlotOccupants: 'pb:repos:list-slot-occupants',
  ReposInitializeOneSlot: 'pb:repos:initialize-one-slot',
  ReposDeleteOneSlot: 'pb:repos:delete-one-slot',
  ReposSetSlotCount: 'pb:repos:set-slot-count',
  /** Grow a slot pool: create+mount the new shado clones in one elevated
   *  batch (privileged), before the per-slot init loop. */
  ReposPrepareGrow: 'pb:repos:prepare-grow',
  /** Perforce base-build flow (Add Repository → Perforce). Preflight
   *  measures the warm folder + drive free space and gates on a 5% margin;
   *  build runs the elevated `shado create` (UAC) and captures the synced
   *  changelist so slots can flush to it. */
  ReposBasePreflight: 'pb:repos:base-preflight',
  ReposBuildBase: 'pb:repos:build-base',
  /** Main→renderer progress lines streamed during the (long) folder measure
   *  and base build, so the wizard shows live, accurate progress. */
  ReposBaseProgress: 'pb:repos:base-progress',
  /** Main→renderer progress while opening a huge changed-file set into a
   *  Perforce changelist (`p4 add/edit` over thousands of files). Empty = done. */
  P4OpenProgress: 'pb:p4:open-progress',

  /** Notifications. Anywhere in the app can `notify(...)` to record
   *  a row + fan out a toast + bell-icon update. The renderer also
   *  invokes the dispatch channel so renderer-detected events (new
   *  PR review, etc.) flow through the same dedup + persistence. */
  NotificationsList: 'pb:notifications:list',
  NotificationsUnreadCount: 'pb:notifications:unread-count',
  NotificationsMarkAllRead: 'pb:notifications:mark-all-read',
  NotificationsClearAll: 'pb:notifications:clear-all',
  NotificationsMarkRead: 'pb:notifications:mark-read',
  NotificationsDispatch: 'pb:notifications:dispatch',
  /** Push — main → renderer; fired when a fresh notification lands. */
  NotificationAdded: 'pb:notifications:added',
} as const;

export type IpcChannel = (typeof IpcChannel)[keyof typeof IpcChannel];

export interface CreateChatInput {
  name: string;
  ticket?: string;
  pr?: number;
  prUrl?: string;
  /** Review chats: the PR / review author's login (see ChatRecord.prAuthor). */
  prAuthor?: string;
  branch?: string;
  type?: 'lite' | 'client_test' | 'server_test';
  /** Caller-chosen slot. When set, main verifies it's still free and
   *  sets up a git worktree on `branch`. */
  slotId?: number;
  /** Have main pick the lowest-numbered free slot. Mutually exclusive
   *  with `slotId`; `slotId` wins if both are set. */
  allocateSlot?: boolean;
  /** Branch to fork the chat's branch from. Falls back to git
   *  settings' `defaultBase` when omitted. Used both at chat creation
   *  (worktree base) and later as the PR target. */
  baseBranch?: string;
  /** Repo this chat belongs to. Defaults to `'app'` server-side
   *  for back-compat. Once multi-repo is fully wired, the renderer
   *  picks this from the per-repo new-chat flow. */
  repoId?: string;
  /** Agent backend to use from the first message onward. Defaults to
   *  Claude for back-compat. Model/effort settings are provider-scoped. */
  agent?: AgentBackendId;
  claudeModel?: ClaudeModelId;
  claudeReasoningEffort?: ClaudeReasoningEffort;
  codexModel?: CodexModelId;
  codexReasoningEffort?: CodexReasoningEffort;
  /** Make this a cloud chat: it runs on Anthropic Managed Agents instead
   *  of a local CLI, on top of whatever workspace is chosen. The agent
   *  is Claude. */
  cloud?: boolean;
  /** Run this chat on a host (Preferences ▸ Hosts) instead of this
   *  computer: in one of the host's repositories — at its root, or in a
   *  worktree on `branch` forked from `baseBranch` — or, with no repo, in
   *  a scratch folder there. No local workspace is made. */
  host?: { hostId: string; repoId: string | null; kind: HostWorkspaceKind; branch?: string | null; baseBranch?: string | null };
}

export type CreateChatResult =
  | { ok: true; chat: ChatRecord }
  | { ok: false; reason: 'slots-not-configured' }
  | { ok: false; reason: 'git-not-configured' }
  | { ok: false; reason: 'host-not-found' }
  | { ok: false; reason: 'slot-taken'; slotId: number }
  | { ok: false; reason: 'no-free-slot' }
  | { ok: false; reason: 'worktree-failed'; message: string };

/** One transcript search hit: where it is, and the text around it. */
export interface TranscriptSearchHit {
  chatId: string;
  chatName: string;
  /** The chat is archived; going to it reopens it. */
  closed: boolean;
  messageId: string;
  /** The message's position in its chat (get_chat_transcript's index). */
  index: number;
  role: MessageRole;
  kind: MessageKind;
  ts: number;
  offset: number;
  before: string;
  match: string;
  after: string;
}

export interface TranscriptSearchOptions {
  /** Only these chats; default every open chat (plus archived with includeClosed). */
  chatIds?: string[];
  includeClosed?: boolean;
  /** text: a literal substring (3+ chars); fts: FTS5 syntax. */
  mode?: 'text' | 'fts';
  contextChars?: number;
  maxResults?: number;
  caseSensitive?: boolean;
}

/** What the Search panel can complete: every ticket key, PR number and
 *  chat name on a non-deleted chat, most recently active first. */
export interface ChatRefs {
  tickets: Array<{ key: string; chatName: string; closed: boolean }>;
  prs: Array<{ number: number; chatName: string; closed: boolean }>;
  chats: Array<{ id: string; name: string; closed: boolean }>;
}

export type TranscriptSearchResult =
  | { ok: true; hits: TranscriptSearchHit[] }
  | { ok: false; error: string };

export interface ForkChatInput {
  chatId: string;
  /** Name for the fork. Built by the renderer so it is localized;
   *  main falls back to "<name> (fork)". */
  name?: string;
}

/** Result of `pb:chats:fork` — the create failures, plus a source chat
 *  that no longer exists. */
export type ForkChatResult = CreateChatResult | { ok: false; reason: 'not-found' };

/** Result of `pb:chats:reopen`. `ok: false` lets the renderer surface
 *  a meaningful error (e.g. no-slots modal) instead of silently no-oping. */
export type ReopenChatResult =
  | { ok: true; chat: ChatRecord }
  | { ok: false; reason: 'not-found' }
  | { ok: false; reason: 'no-free-slot' }
  | { ok: false; reason: 'worktree-failed'; message: string };


/** New-repo form payload. `id` is the user-chosen short name and is
 *  permanent — used as the folder segment in worktree paths and the
 *  prefix on slot parking branches. `mode` is also write-once. */
export interface CreateRepoInput {
  id: string;
  repoPath: string;
  color: string;
  slotPrefix: string;
  defaultBase: string;
  slotCount: number;
  mode: RepoWorktreeMode;
  /** Detected source control. Defaults to 'git' when omitted. Perforce repos
   *  are always slot-mode and carry a `p4` config built by the base flow. */
  scm?: SourceControlProviderId;
  /** Perforce connection + frozen-base config. Required when scm==='perforce'
   *  (the create handler rejects a perforce repo without it). */
  p4?: PerforceRepoConfig;
}

/** Result of the Perforce base disk preflight. All byte counts; the UI
 *  formats + decides messaging. `ok===false` ⇒ block the build. */
export interface BasePreflightInfo {
  folderBytes: number;
  fileCount: number;
  freeBytes: number;
  /** folderBytes × 1.05 — minimum free space to allow the build. */
  neededBytes: number;
  /** Suggested expandable-VHDX ceiling (`--size-gb`). */
  sizeGb: number;
  ok: boolean;
}

/** Connection + mapping discovered from the Perforce client workspace whose
 *  Root is the picked folder — everything the Add-Repository connect step
 *  would otherwise ask the user to retype. */
export interface P4WorkspaceInfo {
  client: string;
  port: string;
  user: string;
  /** Depot root from the client's View (e.g. //depot/PopBotGame). */
  depotPath: string;
  /** The changelist the workspace is synced to (#have), 0 if unknown. */
  baseChangelist: number;
}

/** Input to the elevated base build. `baseName` is the shado project name;
 *  `depotPath` + connection let us capture the synced changelist. */
export interface BuildBaseInput {
  repoPath: string;
  /** Repo short id — pins SHADO_HOME to workspaces/<id>/shado. */
  repoId: string;
  baseName: string;
  sizeGb: number;
  port: string;
  user: string;
  depotPath: string;
  /** Changelist already discovered from the workspace (#have). Used as a
   *  fallback when the server-side capture at build time can't resolve it. */
  baseChangelist?: number;
  /** Slot folder prefix + count. The base AND all slot clones are created in
   *  the SAME elevated session (one UAC), so slot-init stays non-privileged. */
  slotPrefix: string;
  slotCount: number;
}

export type BuildBaseResult =
  | { ok: true; baseChangelist: number; baseMb: number; log: string }
  | { ok: false; error: string };

/** Edit-existing-repo payload. `id` selects the row; `mode` is omitted
 *  by design (mode is creation-only). */
export interface UpdateRepoInput {
  id: string;
  repoPath: string;
  color: string;
  slotPrefix: string;
  defaultBase: string;
  slotCount: number;
  /** Perforce only — agent working dir (path under the mount root; `/` = the
   *  mount root). Merged into the existing p4 config; omitted for git repos. */
  agentCwd?: string;
}

export type RepoCreateResult =
  | { ok: true; repo: RepoRecord }
  | { ok: false; reason: 'duplicate-id' }
  | { ok: false; reason: 'duplicate-path'; existingId: string }
  | { ok: false; reason: 'invalid'; message: string };

export type RepoUpdateResult =
  | { ok: true; repo: RepoRecord }
  | { ok: false; reason: 'not-found' };

/** Per-slot result of one step in the Configure Slots flow. */
export type RepoSlotStepResult =
  | { ok: true; slotId: number; alreadyReady?: boolean }
  | { ok: false; slotId: number; error: string }
  | { ok: false; reason: 'repo-not-found' }
  | { ok: false; reason: 'wrong-mode' }
  | { ok: false; reason: 'slot-in-use'; chatName: string };

export interface ClosePrepResult {
  hasWorktree: boolean;
  dirty: boolean;
  /** First N porcelain status lines for the close-confirm UI. */
  files: string[];
  /** Path of the worktree that will be removed (informational). */
  worktreePath: string | null;
}

export interface CloseChatOptions {
  /** When true and the worktree is dirty, run `git stash push` before
   *  removing so the user can recover. */
  stash?: boolean;
}

export interface SendMessageInput {
  chatId: string;
  text: string;
  /** Files attached to this turn. Images are read by the main process,
   *  base64-encoded, and sent to Claude as proper image content blocks
   *  (not as on-disk path references the agent has to Read separately).
   *  Non-image files keep the path-reference behaviour for now —
   *  Claude reads them with its Read tool, same as before. */
  attachments?: PickedAttachment[];
}

export interface ApprovePermissionInput {
  chatId: string;
  permissionId: string;
  decision: PermissionDecision;
}

export interface ConfigureAgentInput {
  chatId: string;
  agent: AgentBackendId;
  claudeModel?: ClaudeModelId;
  claudeReasoningEffort?: ClaudeReasoningEffort;
  codexModel?: CodexModelId;
  codexReasoningEffort?: CodexReasoningEffort;
}

/** Result of probing a single agent CLI backend (claude / codex). */
export interface AgentBackendStatus {
  /** True when the CLI was found on PATH and `--version` ran. */
  ok: boolean;
  /** Version string from `--version`, when ok. */
  version?: string;
  /** Failure reason when not ok (e.g. "claude not found on PATH"). */
  error?: string;
  /** Whether the CLI is signed in (`claude auth status` / `codex login
   *  status`). Only meaningful when `ok`; 'unknown' when the CLI didn't
   *  say (an older CLI, a timeout). */
  auth?: AuthState;
}

export type AuthProvider = 'claude' | 'codex';

/** A Claude account PopBot runs on (claudeAccounts.ts): its long-lived
 *  token never leaves the main process. */
export interface ClaudeAccountInfo {
  localExcluded?: boolean;
  id: string;
  label: string;
  /** When its current token was saved. */
  addedAt: number;
  /** The one every chat runs on. */
  active: boolean;
  /** Out of usage until then (ms): chats run on another account meanwhile. */
  outOfUsageUntil?: number;
  /** Its saved sign-in can't be read on this computer (so it can't be
   *  used until it is signed in again). */
  unreadable?: boolean;
  /** Claude refused its sign-in in a chat here since it was last replaced. */
  needsSignIn?: boolean;
}

export interface ClaudeAccountsState {
  accounts: ClaudeAccountInfo[];
  /** False where the OS has no encrypted store to keep tokens in. */
  encryptionAvailable: boolean;
  /** Hosts that answered but run a PopBot host too old to take accounts
   *  (by name). A host that is merely unreachable is not listed. */
  outdatedHosts?: string[];
}

/**
 * Why an accounts action failed — what the window words its message by
 * (`error` is only the detail, e.g. the CLI's own text):
 *   refused       Claude would not run a request on this sign-in
 *   timeout       the check did not finish in time
 *   no-cli        the Claude command-line tool was not found
 *   no-store      this computer has no encrypted place to keep a sign-in
 *   sign-in-gone  the browser sign-in is no longer waiting to be saved
 */
export type ClaudeAccountsFailure = 'refused' | 'timeout' | 'no-cli' | 'no-store' | 'sign-in-gone' | 'other';

export type ClaudeAccountsResult =
  | ({ ok: true } & ClaudeAccountsState)
  | ({ ok: false; error: string; reason: ClaudeAccountsFailure } & ClaudeAccountsState);

/**
 * Progress of a sign-in PopBot runs for the user (`claude setup-token`,
 * main/agents/claudeSetupToken.ts), pushed on `pb:claude-accounts:sign-in-event`.
 * The token itself never reaches the window: `token-ready` says the main
 * process holds it, to be saved with addSignedIn / setTokenSignedIn.
 */
export type ClaudeSignInEvent =
  /** The sign-in page for this attempt. */
  | { type: 'url'; url: string }
  /** Claude is waiting for the code the sign-in page shows. */
  | { type: 'ready-for-code' }
  | { type: 'checking-code' }
  /** The code was not accepted; this attempt is over (start another). */
  | { type: 'code-refused'; message: string }
  | { type: 'token-ready' }
  /** `no-token`: Claude finished signing in, but PopBot could not read
   *  the result (the token can still be pasted by hand). */
  | { type: 'failed'; message: string; reason?: 'no-token' };

/**
 * A Codex account PopBot runs on (codexAccounts.ts): a ChatGPT sign-in
 * made inside PopBot. Its tokens never leave the main process (hosts are
 * sent a short-lived one). Unlike a Claude token it has no fixed end:
 * PopBot renews it every few days for as long as OpenAI lets it.
 */
export interface CodexAccountInfo {
  localExcluded?: boolean;
  id: string;
  /** The name shown: the sign-in's email until renamed. */
  label: string;
  /** The ChatGPT account's email, when Codex reported one. */
  email: string | null;
  /** The ChatGPT plan as Codex names it ("plus", "pro", "team",
   *  "business", "enterprise", …), or null when unknown. */
  plan: string | null;
  /** When its current sign-in was saved. */
  addedAt: number;
  /** The one every Codex chat runs on. */
  active: boolean;
  /** Out of usage until then (ms): chats run on another account meanwhile. */
  outOfUsageUntil?: number;
  /** Its saved sign-in can't be read on this computer (so it can't be
   *  used until it is signed in again). */
  unreadable?: boolean;
  /** Its sign-in stopped working — OpenAI refused it in a chat, or would
   *  not renew it — so it can't be used until it is signed in again. */
  needsSignIn?: boolean;
}

export interface CodexAccountsState {
  accounts: CodexAccountInfo[];
  /** False where the OS has no encrypted store to keep a sign-in in. */
  encryptionAvailable: boolean;
  /** Hosts that answered but run a PopBot host too old to take Codex
   *  accounts (by name). A host that is merely unreachable is not listed. */
  outdatedHosts?: string[];
}

/**
 * Why a Codex accounts action failed — what the window words its message
 * by (`error` is only the detail, e.g. Codex's own text):
 *   no-cli        the Codex command-line tool was not found
 *   no-store      this computer has no encrypted place to keep a sign-in
 *   sign-in-gone  the browser sign-in is no longer waiting to be saved
 *   duplicate     that ChatGPT account is already one of the accounts
 *   mismatch      (renewing) the browser signed in as a different ChatGPT
 *                 account than the one being renewed
 */
export type CodexAccountsFailure = 'no-cli' | 'no-store' | 'sign-in-gone' | 'duplicate' | 'mismatch' | 'other';

export type CodexAccountsResult =
  | ({ ok: true } & CodexAccountsState)
  | ({ ok: false; error: string; reason: CodexAccountsFailure } & CodexAccountsState);

/**
 * Progress of a ChatGPT sign-in PopBot runs for the user (Codex's own
 * sign-in, in a private folder: main/agents/codexSignIn.ts), pushed on
 * `pb:codex-accounts:sign-in-event`. There is nothing to paste: the user
 * signs in on the page and the browser hands Codex the result. The
 * tokens never reach the window: `signed-in` says the main process holds
 * them, to be saved with addSignedIn / renewSignedIn.
 */
export type CodexSignInEvent =
  /** The sign-in page for this attempt (also opened in the browser when
   *  the sign-in was started with `openBrowser`). */
  | { type: 'url'; url: string }
  /** Signed in. `duplicateOf`: the id of the account that already holds
   *  this ChatGPT account (adding it again is refused; renewing that
   *  account with it is fine). `outOfUsageUntil`: signed in, but with no
   *  usage left until then (ms). */
  | { type: 'signed-in'; email: string | null; plan: string | null; duplicateOf?: string; outOfUsageUntil?: number }
  /** The sign-in did not finish; this attempt is over (start another). */
  | { type: 'failed'; message: string };
export type AuthState = 'signed-in' | 'signed-out' | 'unknown';

/** Push from a running CLI login (`pb:auth:login-event`). */
export type AuthLoginEvent =
  | { provider: AuthProvider; type: 'output'; line: string }
  /** The login printed a URL — the browser fallback link. */
  | { provider: AuthProvider; type: 'url'; url: string }
  /** The login is asking for a code to be pasted. */
  | { provider: AuthProvider; type: 'prompt-code' }
  | { provider: AuthProvider; type: 'exit'; code: number; message?: string };

/** Online/offline state of the agent CLI backends. */
/** How cloud chats are set up on this machine. */
export interface CloudStatus {
  /** Where the Anthropic API key comes from, or null when there is none. */
  apiKey: 'settings' | 'env' | null;
  /** Where the GitHub token the sandbox clones with comes from. */
  githubToken: 'settings' | 'gh' | null;
  /** A key is saved in Preferences (as opposed to only the environment). */
  hasSettingsKey: boolean;
}

/** What a host answered to a probe: its info, or why it could not be reached. */
export type HostProbeResult = { ok: true; info: HostInfo } | { ok: false; error: string };

/** Where a chat can move: this computer, or a host. */
export type MoveChatTarget = { kind: 'local' } | { kind: 'host'; hostId: string };

/** A move's outcome. `no-matching-repo`: nothing moved — there is no
 *  repository of the chat's repository's name there; ask, and move again
 *  with `withoutRepo` to go without one (its work stays where it was). */
export type MoveChatResult =
  | { ok: true; chat: ChatRecord }
  | { ok: false; reason: 'no-matching-repo'; repo: string; from: string; to: string; branch: string | null }
  | { ok: false; reason?: undefined; error: string };

/** One host's bots, for the Bots tab. */
export interface BotHostListing {
  botFeatures?: HostInfo['botFeatures'];
  accounts?: HostInfo['accounts'];
  hostId: string;
  hostName: string;
  /** The host answered just now. When it did not, `bots` is what it
   *  last reported — they are not running while it is off. */
  reachable: boolean;
  error?: string;
  bots: HostBotInfo[];
  /** Its repositories, for the bot form's repo picker. */
  repos: Array<{ id: string; defaultBase: string }>;
}

export type BotResult<T> = ({ ok: true } & T) | { ok: false; error: string };

export interface SaveHostInput {
  /** Omitted to add a host. */
  id?: string;
  name: string;
  url: string;
  token: string;
}

export interface AgentBackendsStatus {
  claude: AgentBackendStatus;
  codex: AgentBackendStatus;
}

/** Commands the custom menu bar can dispatch to the host window. */
export type WinActionName =
  | 'minimize' | 'maximize-toggle' | 'close' | 'is-maximized'
  | 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'select-all'
  | 'reload' | 'force-reload' | 'toggle-devtools'
  | 'zoom-in' | 'zoom-out' | 'zoom-reset';

/** Surface exposed on `window.popbot` by the preload script. */
export type PickedAttachment = ChatAttachment;

export interface PopBotApi {
  /** Host OS (`process.platform`: 'darwin' | 'win32' | 'linux' | …),
   *  surfaced synchronously so the renderer can branch its chrome (e.g.
   *  the custom Windows titlebar) without an async round-trip. */
  platform: string;
  app: {
    getVersion(): Promise<string>;
    /** Quit the whole app (custom titlebar menu on Windows). */
    quit(): Promise<void>;
  };
  /** Localization. The renderer owns the active locale (persisted via
   *  `settings`); this lets it nudge main to re-localize native chrome. */
  i18n: {
    /** Tell main the UI language changed so it rebuilds the native menu. */
    localeChanged(locale: string): void;
  };
  /** Window chrome controls for the custom menu bar (frameless platforms). */
  win: {
    /** Dispatch a window/edit/view command. Resolves to the maximized
     *  state for 'maximize-toggle' / 'is-maximized', else undefined. */
    action(name: WinActionName): Promise<boolean | void>;
    /** Subscribe to (un)maximize so the menu can relabel. Returns an
     *  unsubscribe function. */
    onMaximizeChange(handler: (maximized: boolean) => void): () => void;
  };
  chats: {
    list(): Promise<ChatRecord[]>;
    listClosed(limit?: number): Promise<ChatRecord[]>;
    create(input: CreateChatInput): Promise<CreateChatResult>;
    close(chatId: string, opts?: CloseChatOptions): Promise<void>;
    closePrep(chatId: string): Promise<ClosePrepResult>;
    reopen(chatId: string): Promise<ReopenChatResult>;
    delete(chatId: string): Promise<void>;
    search(query: string, limit?: number): Promise<ChatRecord[]>;
    /** Attach a slot + worktree to an existing chat that doesn't yet
     *  have one (e.g. it was created before slots were configured). */
    attachSlot(chatId: string): Promise<CreateChatResult>;
    /** Persist the open chats' left-to-right order after a drag-and-drop
     *  in the thumbnail strip. `ids` is the full open set, in order. */
    reorder(ids: string[]): Promise<void>;
    /** Rename a chat. Resolves to the updated record, or null when the
     *  chat is gone or the name was blank. */
    rename(chatId: string, name: string): Promise<ChatRecord | null>;
    /** Fork a chat — see {@link ForkChatInput}. The fork lands right
     *  after the original in the strip. */
    fork(input: ForkChatInput): Promise<ForkChatResult>;
    listMessages(chatId: string, tail?: number): Promise<MessageRecord[]>;
    /** The `limit` messages before `before`, oldest-first: a chat view opens
     *  at its tail and reads a long history back a page at a time. */
    listMessagesBefore(chatId: string, before: { createdAt: number; id: string }, limit: number): Promise<MessageRecord[]>;
    /** Who manages whom: each manager's chat id → the chats it manages. */
    getManages(): Promise<Record<string, string[]>>;
    /** Set the chats `chatId` manages (an empty list: none). */
    setManages(chatId: string, workers: string[]): Promise<void>;
    /** Each chat's auto-continue mode; a chat with none is not listed. */
    getAutoContinue(): Promise<Record<string, 'forever' | 'until-complete'>>;
    setAutoContinue(chatId: string, mode: 'forever' | 'until-complete' | null): Promise<void>;
    /** Full-text search over transcripts, best matches first. */
    searchTranscripts(query: string, opts?: TranscriptSearchOptions): Promise<TranscriptSearchResult>;
    listRefs(): Promise<ChatRefs>;
  };
  diag: {
    /** Write a line to the diagnostic log (see IpcChannel.DiagLog). */
    log(tag: string, data?: Record<string, unknown>): void;
  };
  settings: {
    get<T = unknown>(key: string): Promise<T | null>;
    set(key: string, value: unknown): Promise<void>;
    getAll(): Promise<Record<string, unknown>>;
    delete(key: string): Promise<void>;
  };
  files: {
    /** Returns the 1-based line number of `needle`'s first occurrence
     *  in the file at `path`, or null if the file or text isn't found. */
    lineOfText(path: string, needle: string): Promise<number | null>;
    /** Open a native file picker. `kind: 'image'` filters to common
     *  image extensions; `'any'` accepts anything. Resolves to null
     *  when the user cancels. Supports multi-select. */
    pickAttachment(kind: 'image' | 'any'): Promise<PickedAttachment[] | null>;
    /** Save a pasted clipboard image (raw bytes) to a temp file and return it
     *  as an attachment, same shape as pickAttachment. */
    saveClipboardImage(bytes: ArrayBuffer, ext: string): Promise<PickedAttachment | null>;
    /** A small data-URL thumbnail for an image attachment (composer preview).
     *  Null when the file isn't a decodable raster image. */
    imageThumbnail(path: string): Promise<string | null>;
    /** Open a retained chat attachment in the OS default app. */
    openAttachment(path: string): Promise<{ ok: true } | { ok: false; error: string }>;
    /** Open a file referenced in chat in the configured external editor
     *  (VS Code / Cursor). Relative paths resolve against the chat's cwd;
     *  an optional `:line` suffix on `path` (or the explicit `line` arg)
     *  jumps the cursor. `chatId` may be null for already-absolute paths. */
    openInEditor(
      chatId: string | null,
      path: string,
      line?: number,
    ): Promise<{ ok: true } | { ok: false; error: string }>;
    /** Reveal a path in Finder / Explorer. A directory opens; a file
     *  opens its containing folder with the file selected. Accepts
     *  bare paths and `file://` URLs; relative paths resolve against
     *  the chat's cwd. */
    revealInFolder(
      chatId: string | null,
      path: string,
    ): Promise<{ ok: true } | { ok: false; error: string }>;
    /** Native directory picker. `defaultPath` seeds where the dialog
     *  opens (existing path or its parent if it doesn't exist; falls
     *  back to $HOME when omitted). Returns null on cancel. */
    pickDirectory(opts?: { title?: string; defaultPath?: string }): Promise<string | null>;
  };
  unity: {
    /** Scan Unity Hub's Editor directory and return installed versions
     *  with their binary paths. */
    listVersions(): Promise<Array<{ version: string; binary: string }>>;
    /** Currently-running Unity instances. Used to color slot icons +
     *  decide whether the launcher should focus or spawn. */
    runningProjects(): Promise<Array<{ projectPath: string; pid: number }>>;
  };
  engines: {
    /** Detected editor installs for a game engine (unity → Unity Hub,
     *  unreal → Epic Games). Empty for 'custom' (a freeform command). */
    listVersions(engineId: GameEngineId): Promise<Array<{ version: string; binary: string }>>;
    /** Detect which engine a chat's worktree is — the worktree either IS the
     *  project or HAS one in a child folder. Null when neither Unity nor
     *  Unreal is found. Drives the chat bar's engine icon. */
    detect(worktreePath: string): Promise<GameEngineId | null>;
    /** Install a Unity editor script that shows the full project path in the
     *  Editor title bar, so each slot's window is identifiable. Writes one .cs
     *  file under the Unity project's Assets/. Needs a configured Unity project
     *  path (the binary/subpath from settings) to locate Assets/. */
    installUnityTitleScript(): Promise<{ ok: true; path: string } | { ok: false; error: string }>;
  };
  apps: {
    /** Open / focus an external app pointed at `worktreePath`.
     *  - 'terminal' → user's preferred terminal (iTerm by default)
     *  - 'editor'   → VS Code / Cursor (per editor pref)
     *  - 'git'      → GitHub Desktop or configured git client
     *  - 'unity' | 'unreal' | 'custom' → the game engine's editor / run
     *    command at `<worktreePath>/<projectSubpath>` */
    open(
      kind: 'terminal' | 'editor' | 'git' | GameEngineId,
      worktreePath: string,
      /** Chat id — lets the terminal open in the chat's agent cwd (a Perforce
       *  repo's configured subdir), matching where the agent runs. */
      chatId?: string,
    ): Promise<{ ok: true } | { ok: false; error: string; reason?: 'not-configured' }>;
    /** Snapshot of which apps are currently open for which slots, for
     *  the slot icon row's running indicator. Each kind maps to a Set
     *  of slot worktree basenames (e.g. 'slot-3') that the app
     *  appears to have a window for. */
    running(): Promise<{
      terminal: string[];
      editor: string[];
      git: string[];
      unity: string[];
      unreal: string[];
      custom: string[];
    }>;
  };
  reviews: {
    /** Merged pending reviews across all providers (back-compat / one-shot). */
    list(): Promise<ListReviewsResult>;
    /** Review-capable providers + their independent poll intervals. The
     *  renderer runs one poll timer per provider. */
    providers(): Promise<ReviewProviderInfo[]>;
    /** Pending reviews for ONE provider — the per-provider poll path. */
    listFor(scm: SourceControlProviderId): Promise<ListReviewsResult>;
    /** Fetch one review by number/id for the manual-pin flow. `scm` selects
     *  the review system (git PRs / perforce Swarm); defaults to git. */
    getPr(prNumber: number, scm?: SourceControlProviderId): Promise<GetReviewResult>;
    /** Pull recent open PRs for the WorkItemSearch cache.
     *  Window is read from `settings.panela.search.recentDays`. */
    listRecent(): Promise<ListRecentReviewsResult>;
  };
  repos: {
    list(): Promise<RepoRecord[]>;
    /** Create a new repo. `mode` is set here ONCE — there's no update
     *  path for mode because switching after chats exist would orphan
     *  their worktrees. */
    create(input: CreateRepoInput): Promise<RepoCreateResult>;
    /** Update the editable fields (path / color / slot-prefix /
     *  default-base / slot-count). `mode` and `id` are immutable. */
    update(input: UpdateRepoInput): Promise<RepoUpdateResult>;
    /** Delete. UI must show a type-the-name confirm + a chat-count
     *  warning first. For slot repos this also tears down the shado base +
     *  clones and removes the repo's workspaces folder; a teardown failure
     *  returns `ok:false` (the row is kept) so the UI can show the error. */
    delete(id: string): Promise<{ ok: true } | { ok: false; message: string }>;
    /** Repo ids whose VHDX slot clones are disconnected (a reboot dropped the
     *  mounts) — drives the "Reconnect" banner. Empty = all good. */
    disconnectedSlots(): Promise<string[]>;
    /** User-clicked reconnect: re-attach all disconnected slot clones in one
     *  elevated batch (one UAC the user clearly initiated). */
    reconnectSlots(): Promise<{ ok: boolean; error?: string }>;
    /** Count of non-deleted chats referencing this repo. Powers the
     *  delete-confirm warning. */
    countChats(id: string): Promise<number>;
    /** Detect the SCM of a picked folder for the Add Repository flow.
     *  'git' | 'perforce', or null when it's neither — the UI then shows an
     *  "invalid repo path" error and blocks continuing. */
    detectScm(folder: string): Promise<'git' | 'perforce' | null>;
    /** Connection + depot + #have from the P4 client rooted at the folder,
     *  or null when none maps it (the connect step falls back to manual). */
    detectP4Workspace(folder: string): Promise<P4WorkspaceInfo | null>;
    /** Configure Slots flow building blocks. The renderer drives the
     *  loop one slot at a time so the user sees real progress. */
    listSlotOccupants(id: string): Promise<Array<{ slotId: number; chatName: string }>>;
    /** Idempotent — a slot already on disk reports `alreadyReady: true`. */
    initializeOneSlot(repoId: string, slotId: number): Promise<RepoSlotStepResult>;
    /** Grow prep: create+mount the new shado clones (slots currentCount+1..
     *  toCount) in ONE elevated batch, before the per-slot init loop. A grow
     *  needs `shado clone create`, which is privileged. No-op for a shrink or
     *  non-slot repo. */
    prepareGrow(repoId: string, toCount: number): Promise<{ ok: true } | { ok: false; message: string }>;
    /** Tear down one slot's worktree + delete its parking branch.
     *  Refuses if the slot is currently occupied. */
    deleteOneSlot(repoId: string, slotId: number): Promise<RepoSlotStepResult>;
    /** Commit the new pool size after the per-slot work succeeds. */
    setSlotCount(id: string, n: number): Promise<{ ok: true } | { ok: false; reason: 'not-found' }>;
    /** Perforce base-build preflight: measure the warm folder + the repo
     *  drive's free space and decide if a build can proceed (5% margin). */
    basePreflight(repoPath: string): Promise<BasePreflightInfo>;
    /** Run the elevated `shado create` (UAC) to freeze a base off the warm
     *  folder, then capture the synced changelist for slot flushes. */
    buildBase(input: BuildBaseInput): Promise<BuildBaseResult>;
    /** Subscribe to live progress lines from basePreflight()/buildBase().
     *  Returns an unsubscribe fn. */
    onBaseProgress(cb: (message: string) => void): () => void;
    /** Subscribe to progress while opening a large changed-file set into a
     *  Perforce changelist. Empty message = done. Returns an unsubscribe fn. */
    onP4OpenProgress(cb: (message: string) => void): () => void;
  };
  sentry: {
    /** Verify a Sentry auth token + org slug. The renderer passes the
     *  in-flight token from the prefs form; main hits Sentry once. */
    test(input: { token: string; orgSlug: string }): Promise<SentryTestResult>;
  };
  slack: {
    /** Verify a Slack xoxp- user token by hitting auth.test. */
    test(token: string): Promise<SlackTestResult>;
  };
  linear: {
    test(apiKey: string): Promise<LinearTestResult>;
    listIssues(): Promise<{
      issues: LinearIssueDto[];
      notConfigured?: boolean;
      authFailed?: boolean;
      error?: string;
    }>;
    /** List active projects for the configured account/team. Used by
     *  the project picker in Preferences. Pass an explicit apiKey when
     *  the user is editing a draft key that isn't saved yet. */
    listProjects(opts?: { apiKey?: string; teamKey?: string }): Promise<{
      projects: LinearProjectDto[];
      notConfigured?: boolean;
      authFailed?: boolean;
      error?: string;
    }>;
    /** Workflow states for a team — feeds the per-issue status picker. */
    listStates(teamId: string): Promise<{
      states: LinearWorkflowStateDto[];
      notConfigured?: boolean;
      authFailed?: boolean;
      error?: string;
    }>;
    /** Fetch one Linear issue by identifier (e.g. ENG-12345) for the
     *  manual-pin flow on PanelA. */
    getIssue(identifier: string): Promise<
      | { ok: true; issue: LinearIssueDto }
      | { ok: false; reason: 'not-found' | 'not-configured' | 'auth-failed' | 'error'; error?: string }
    >;
    /** Pull recent issues for the WorkItemSearch cache. */
    listRecent(): Promise<{
      issues: LinearIssueDto[];
      notConfigured?: boolean;
      authFailed?: boolean;
      error?: string;
    }>;
    /** Move an issue to a new workflow state. */
    setIssueState(issueId: string, stateId: string): Promise<
      | { ok: true; stateName: string | null }
      | { ok: false; reason: string }
    >;
    /** Idempotent promote-to-In-Progress. Returns `promoted: true`
     *  when we actually moved it, `promoted: false` when the state
     *  was already at-or-past dev work and we left it alone. */
    promoteIssue(identifier: string): Promise<
      | { ok: true; promoted: boolean; stateName?: string }
      | { ok: false; reason: string }
    >;
  };
  jira: {
    /** Verify draft Jira credentials. Returns the same result shape as
     *  `linear.test` so the Preferences forms can share status rendering. */
    test(settings: JiraSettings): Promise<LinearTestResult>;
    /** List projects for the supplied draft credentials. */
    listProjects(settings: JiraSettings): Promise<{
      projects: LinearProjectDto[];
      notConfigured?: boolean;
      authFailed?: boolean;
      error?: string;
    }>;
  };
  github: {
    /** Verify the `gh` CLI is installed + authenticated and report how
     *  many configured repos the Tickets queue spans. No args — GitHub
     *  reuses the `gh` login rather than its own credentials. Feeds the
     *  GitHub Preferences form's status line. */
    test(): Promise<GithubTestResult>;
  };
  term: {
    open(chatId: string, cwd: string, cols?: number, rows?: number): Promise<{ ok: true; buffer: string }>;
    write(chatId: string, data: string): Promise<void>;
    resize(chatId: string, cols: number, rows: number): Promise<void>;
    onData(handler: (event: { chatId: string; data: string }) => void): () => void;
  };
  git: {
    status(chatId: string): Promise<GitStatusResultOrErr>;
    diff(input: GitDiffInput): Promise<GitDiffResultOrErr>;
    commit(input: GitCommitInput): Promise<GitCommitResult>;
    revert(input: GitRevertInput): Promise<GitRevertResult>;
    /** Perforce: mint a login ticket from a typed password (in-app login). */
    p4Login(input: { chatId: string; password: string }): Promise<{ ok: boolean; error?: string }>;
    /** Ambient (machine-level) Perforce login status — for startup + detection. */
    p4LoginStatus(): Promise<'no-p4' | 'logged-in' | 'expired' | 'unreachable'>;
    /** Log in the ambient Perforce connection from a typed password. */
    p4LoginAmbient(input: { password: string }): Promise<{ ok: boolean; error?: string }>;
    /** Act on an auto-muted spam folder: persist ignore / session-mute / reconcile. */
    p4SpamAction(input: { chatId: string; path: string; action: 'p4ignore' | 'prefs' | 'session' | 'reconcile' }): Promise<{ ok: boolean }>;
    /** Perforce: shelve the checked (depot-key) paths into a new shelf.
     *  keepWorking = Copy to shelf (leave files opened); else Move to shelf. */
    shelve(input: { chatId: string; paths: string[]; message?: string; keepWorking?: boolean }): Promise<{ ok: true; change: string } | { ok: false; error: string }>;
    /** Perforce: unshelve (restore + remove) the checked shelved FILES, grouped
     *  by their changelist. */
    unshelve(input: { chatId: string; items: import('./perforce').P4ShelfItem[] }): Promise<{ ok: true } | { ok: false; error: string }>;
    /** Perforce: discard the checked shelved FILES, grouped by their changelist. */
    deleteShelf(input: { chatId: string; items: import('./perforce').P4ShelfItem[] }): Promise<{ ok: true } | { ok: false; error: string }>;
    filesInCommit(input: GitFilesInCommitInput): Promise<GitFilesInCommitResult>;
    /** Resolve a cwd from either the chat (its worktree) or the repo
     *  (the source clone path), in that order, then list base branches.
     *  Pre-chat callers (e.g. the new-chat dialog) pass `repoId`.
     *  Existing in-chat callers continue to pass `chatId`. */
    listBaseBranches(input: { chatId?: string | null; repoId?: string | null }): Promise<GitBaseBranchesResult>;
    /** The branch-name username (e.g. `benjcooley`), auto-derived from
     *  gh/git when not explicitly set in Source-control settings. */
    username(): Promise<string>;
    detectPr(chatId: string): Promise<GitDetectPrResult>;
  };
  agent: {
    send(input: SendMessageInput): Promise<void>;
    stop(chatId: string): Promise<void>;
    /** Clear a chat: every message, here and in the database, and the
     *  agent's conversation behind them — wherever it runs. The chat
     *  itself (workspace, settings) stays; its next message starts over. */
    clear(chatId: string): Promise<void>;
    /** Shut a chat's agent down, running or paused, wherever it runs: its
     *  session on its host or in the cloud, or here its turn and process.
     *  The next message starts a new session, resuming the conversation. */
    shutdown(chatId: string): Promise<void>;
    /** Compact the chat's context. Claude only — for a Codex chat the
     *  host answers with a warning diagnostic instead (Codex compacts on
     *  its own). Progress comes back as `compaction` events on onEvent. */
    compact(chatId: string): Promise<void>;
    configure(input: ConfigureAgentInput): Promise<ChatRecord>;
    approve(input: ApprovePermissionInput): Promise<void>;
    recover(chatId: string): Promise<void>;
    listSessions(chatId: string): Promise<{
      ok: true;
      sessions: Array<{
        sessionId: string;
        summary: string;
        lastModified: number;
        fileSize?: number;
        firstPrompt?: string;
        gitBranch?: string;
        cwd?: string;
      }>;
    } | { ok: false; reason: 'no-worktree' | 'error'; error?: string }>;
    setSession(chatId: string, sessionId: string): Promise<void>;
    /** Confirm the SDK session JSONL for this chat still exists where
     *  the SDK expects it. `'ok'` when present (or no session pinned).
     *  `'missing'` when the JSONL is gone — UI should show a banner. */
    validateSession(chatId: string): Promise<{ state: 'ok' | 'missing' | 'unknown'; details?: string }>;
    /** Recover from a context-loss event by spawning fresh + priming
     *  with the existing transcript. Capped to keep the prompt size
     *  reasonable; older turns get trimmed first. */
    restartWithContext(chatId: string): Promise<void>;
    /** Probe the agent CLI backends (claude / codex) and report whether
     *  each is installed + runnable. Drives the readiness panel so the
     *  user can see which agents are online before starting a chat. */
    backendsStatus(): Promise<AgentBackendsStatus>;
    /**
     * Subscribe to the agent event push stream. The handler fires for
     * events from any chat; filter on `chatId` if needed.
     * Returns an unsubscribe function.
     */
    onEvent(handler: (event: AgentEvent) => void): () => void;
  };
  auth: {
    /** Start the CLI's sign-in. Resolves once the process is running (or
     *  says why it couldn't start); progress arrives on onLoginEvent. */
    startLogin(provider: AuthProvider): Promise<{ ok: true } | { ok: false; error: string }>;
    /** Feed a line (the pasted code) to the running sign-in. */
    sendLoginInput(provider: AuthProvider, text: string): Promise<boolean>;
    cancelLogin(provider: AuthProvider): Promise<void>;
    onLoginEvent(handler: (event: AuthLoginEvent) => void): () => void;
  };
  /** PopBot's Claude accounts: every chat — here and on every host — runs
   *  on the active one's long-lived token (`claude setup-token`). */
  claudeAccounts: {
    list(): Promise<ClaudeAccountsState>;
    /** The accounts changed on their own (a failover, another window). */
    onChanged(handler: (state: ClaudeAccountsState) => void): () => void;
    /** Verify the token, then add the account (the first becomes active). */
    add(label: string, token: string): Promise<ClaudeAccountsResult>;
    /** Verify a new token for an account, then replace its old one. */
    setToken(id: string, token: string): Promise<ClaudeAccountsResult>;
    rename(id: string, label: string): Promise<ClaudeAccountsResult>;
    remove(id: string): Promise<ClaudeAccountsResult>;
    /** Switch every chat to this account (null: the CLI's own login). */
    setActive(id: string | null): Promise<ClaudeAccountsResult>;
    /** Start a sign-in PopBot runs itself. `openBrowser: false` leaves
     *  opening the sign-in page to the window (to pick which account);
     *  `cliOpensBrowser` says when the CLI opened one all the same (where
     *  it can't be told not to). */
    signInStart(opts?: { openBrowser?: boolean }): Promise<{ ok: true; cliOpensBrowser: boolean } | { ok: false; error: string }>;
    /** Give the running sign-in the code from the sign-in page. */
    signInCode(code: string): Promise<boolean>;
    /** Stop the running sign-in and forget any token it produced. */
    signInCancel(): Promise<void>;
    onSignInEvent(handler: (event: ClaudeSignInEvent) => void): () => void;
    /** Save the token the sign-in just produced as a new account. */
    addSignedIn(label: string): Promise<ClaudeAccountsResult>;
    /** Save the token the sign-in just produced as this account's token. */
    setTokenSignedIn(id: string): Promise<ClaudeAccountsResult>;
  };
  /** PopBot's Codex accounts: every Codex chat — here and on every host —
   *  runs on the active one's ChatGPT sign-in. */
  codexAccounts: {
    list(): Promise<CodexAccountsState>;
    /** The accounts changed on their own (a failover, another window). */
    onChanged(handler: (state: CodexAccountsState) => void): () => void;
    rename(id: string, label: string): Promise<CodexAccountsResult>;
    remove(id: string): Promise<CodexAccountsResult>;
    /** Switch every Codex chat to this account (null: this computer's own
     *  Codex sign-in). */
    setActive(id: string | null): Promise<CodexAccountsResult>;
    /** Start a ChatGPT sign-in. `openBrowser: false` leaves opening the
     *  sign-in page to the window (the link arrives as a `url` event), so
     *  the user can open it where the right ChatGPT account is signed in. */
    signInStart(opts?: { openBrowser?: boolean }): Promise<{ ok: true } | { ok: false; error: string }>;
    /** Stop the running sign-in and forget anything it produced. */
    signInCancel(): Promise<void>;
    onSignInEvent(handler: (event: CodexSignInEvent) => void): () => void;
    /** Save the sign-in just made as a new account (the first becomes active). */
    addSignedIn(label: string): Promise<CodexAccountsResult>;
    /** Save the sign-in just made as this account's sign-in. */
    renewSignedIn(id: string): Promise<CodexAccountsResult>;
  };
  cloud: {
    /** Which key and GitHub token cloud chats would run with. */
    status(): Promise<CloudStatus>;
    /** Does this Anthropic API key work for Managed Agents? An
     *  organization-level key needs the workspace it should use. */
    testKey(apiKey: string, workspaceId?: string): Promise<{ ok: true } | { ok: false; error: string }>;
    /** Fast-forward the chat's checkout to what the cloud pushed. */
    pull(chatId: string): Promise<{ ok: true; summary: string } | { ok: false; error: string }>;
    /** Shut the chat's cloud session down on the server. The next
     *  message starts a new one, primed with the conversation. */
    shutdown(chatId: string): Promise<void>;
  };
  hosts: {
    list(): Promise<HostRecord[]>;
    account(hostId: string, agent: 'claude' | 'codex', id: string, allowed: string[]): Promise<BotResult<object>>;
    /** Add or update a host; fields apply as they are left. */
    save(input: SaveHostInput): Promise<HostRecord>;
    remove(id: string): Promise<void>;
    /** Ask a host what it is and has: version, the CLIs it found, its
     *  repositories, the chats it is running. */
    probe(url: string, token: string): Promise<HostProbeResult>;
    /** Branches of one of a host's repositories, for the new-chat dialog. */
    branches(hostId: string, repoId: string): Promise<{ ok: true; branches: string[] } | { ok: false; error: string }>;
    /** A host repository's slot pool and who holds each slot. */
    slots(hostId: string, repoId: string): Promise<{ ok: true; slots: HostSlotsInfo } | { ok: false; error: string }>;
    /** Add or change a repository on the host (path, base branch, slot
     *  pool); the host rewrites its config. */
    saveRepo(hostId: string, repo: Partial<HostRepo> & { id: string }): Promise<{ ok: true; repo: HostRepo } | { ok: false; error: string }>;
    removeRepo(hostId: string, repoId: string): Promise<{ ok: true } | { ok: false; error: string }>;
    /** End the chat's session on its host. The next message starts a
     *  new one there, resuming the same conversation. */
    shutdown(chatId: string): Promise<void>;
  };
  chatMove: {
    /** Move a chat — its conversation, branch and uncommitted work — to
     *  another machine. See src/main/ipc/moveChat.ts. */
    move(chatId: string, target: MoveChatTarget, opts?: { withoutRepo?: boolean }): Promise<MoveChatResult>;
  };
  bots: {
    /** Every host's bots. `refresh` asks the hosts again first. */
    list(refresh?: boolean): Promise<BotHostListing[]>;
    /** Make a bot on a host (`botId` null) or change one. */
    save(hostId: string, botId: string | null, input: HostBotInput): Promise<BotResult<{ bot: HostBotInfo }>>;
    /** Stop it and remove it from its host, with its chat here. */
    kill(hostId: string, botId: string): Promise<BotResult<object>>;
    action(hostId: string, botId: string, action: 'wake' | 'pause' | 'resume' | 'reset'): Promise<BotResult<object>>;
    /** The bot's chat record, made if missing, for the renderer to open
     *  as a column like any chat. */
    open(hostId: string, botId: string, runId?: string): Promise<BotResult<{ chat: ChatRecord }>>;
  };
  updates: {
    /** Subscribe to "newer release available, download manually" pushes
     *  (unsigned build / updater error fallback). Returns an unsubscribe
     *  function. */
    onAvailable(handler: (info: UpdateInfo) => void): () => void;
    /** Subscribe to download-progress pushes (0–100). Returns an
     *  unsubscribe function. */
    onProgress(handler: (progress: UpdateProgress) => void): () => void;
    /** Subscribe to "update downloaded, ready to install" pushes.
     *  Returns an unsubscribe function. */
    onDownloaded(handler: (info: UpdateReady) => void): () => void;
    /** Quit and install the staged update. The app relaunches. */
    install(): void;
    /** Run an on-demand update check (About dialog). */
    check(): Promise<UpdateCheckResult>;
    /** The staged update, if one is pending. `onDownloaded` only fires for
     *  renderers already listening, so call this on mount to catch an
     *  update staged before (or between) window lifetimes. */
    getStaged(): Promise<UpdateReady | null>;
    /** Subscribe to "open the About dialog" pushes (native macOS menu).
     *  Returns an unsubscribe function. */
    onShowAbout(handler: () => void): () => void;
  };
  notifications: {
    /** Most-recent notifications (default 50). */
    list(limit?: number): Promise<NotificationRecord[]>;
    unreadCount(): Promise<number>;
    markAllRead(): Promise<void>;
    /** Hard-delete every notification. Backs the bell's "Clear all"
     *  button — wiping the list so a busy queue doesn't pile up. */
    clearAll(): Promise<void>;
    markRead(id: string): Promise<void>;
    /** Dispatch from anywhere — main de-dups + persists + pushes a
     *  toast/dropdown update to every window. Returns the persisted
     *  record, or null if it was dropped as a duplicate. */
    dispatch(input: NotifyInput): Promise<NotificationRecord | null>;
    /** Subscribe to push events for newly-arrived notifications. */
    onAdded(handler: (rec: NotificationRecord) => void): () => void;
  };
}

declare global {
  interface Window {
    popbot: PopBotApi;
  }
}
