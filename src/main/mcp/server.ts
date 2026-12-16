/**
 * The `popbot` MCP server: the tools every chat's agent gets to drive
 * PopBot itself — list, create, close and reopen chats, message another
 * chat and wait for its answer, start code reviews and ticket chats,
 * read and search transcripts.
 *
 * Transport: MCP Streamable HTTP on 127.0.0.1, a random port, and a
 * per-launch secret in the path — so only processes PopBot itself
 * started can find it, and no header-based auth is needed (Codex's
 * config and Claude's `mcpServers` both take a bare URL). The chat id is
 * in the path too, so a tool knows which chat is calling: a chat cannot
 * close or message itself, and "this chat" is a valid transcript target.
 *
 * Stateless: every request gets its own McpServer + transport bound to
 * the calling chat (the SDK's recommended shape for stateless HTTP; a
 * server per request is cheap and no request ids collide). The tool
 * handlers are injected so this file is testable against fakes and the
 * real ones (popbotTools.ts) can reach the DB and AgentHost.
 */
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import type { ChatRefs, TranscriptSearchHit } from '@shared/ipc';

export interface ChatSummary {
  id: string;
  name: string;
  status: string;
  agent: string;
  repoId: string;
  branch: string | null;
  ticket: string | null;
  pr: number | null;
  cloud: boolean;
  /** The PopBot host the chat runs on; null for this computer. */
  host: string | null;
  closed: boolean;
  lastActiveAt: number;
  /** The chat the tool call came from. */
  isCaller: boolean;
  /** What it is to the caller, as the user set it: its WORKER (the
   *  caller manages it), its MANAGER (it manages the caller), or OTHER.
   *  Only WORKERs can be sent messages or files; anyone can be mailed. */
  relationship: Relationship;
}

export type Relationship = 'WORKER' | 'MANAGER' | 'OTHER';

/** A host from Preferences ▸ Hosts, as it answered just now. */
export interface HostSummary {
  id: string;
  name: string;
  /** Open chats on it, as this computer has them. */
  openChats: number;
  reachable: boolean;
  /** Why it could not be reached. */
  error?: string;
  version?: string;
  claude?: boolean;
  codex?: boolean;
  repos?: Array<{ id: string; defaultBase: string; mode: 'slots' | 'ephemeral'; slotCount: number }>;
}

/** A bot on a host, as list_bots shows it to a chat. */
export interface BotSummary {
  id: string;
  name: string;
  host: string;
  /** False when its host did not answer: it is not running now. */
  hostReachable: boolean;
  /** Its chat — get_chat_transcript reads what it has been doing. */
  chatId: string;
  state: 'idle' | 'working' | 'error' | 'paused' | 'offline';
  githubLogin: string | null;
  triggers: Array<{ github: string | null; labels: string[] } | { schedule: string } | { kind: 'linear' | 'slack' }>;
  watching: Array<{ repo: string; number: number; title: string; ci: string; decision: string }>;
  lastError: string | null;
}

/** A file transfer, as the tools report it. */
export interface FileTransferSummary {
  transferId: string;
  from: string;
  fromPath: string;
  to: string;
  /** The chats at either end, by name. */
  fromChat: string | null;
  toChat: string;
  /** Where it lands on `to` — always under ~/popbot/sent_files. */
  destPath: string | null;
  state: 'offered' | 'declined' | 'expired' | 'starting' | 'sending' | 'verifying' | 'done' | 'failed' | 'cancelled';
  bytes: number;
  size: number;
  percent: number;
  /** Times it has had to resume after a dropped connection, plus one. */
  attempt: number;
  sha256: string | null;
  error: string | null;
}

export type ToolFailure = { error: string };

/** A message as list_mailbox shows it: enough to decide, no body. */
export interface MailListing {
  id: string;
  from: string;
  fromChat: string | null;
  /** Who it is from, to you: your WORKER, your MANAGER, or OTHER (any
   *  other agent, or PopBot itself). */
  relationship: Relationship;
  summary: string;
  hasBody: boolean;
  replyTo: string | null;
  at: string;
  /** Every message is gone five minutes after it arrived. */
  expires: string;
  read: boolean;
}

/** A message as read_message returns it. */
export interface MailRead {
  id: string;
  from: string;
  fromChat: string | null;
  summary: string;
  body: string | null;
  replyTo: string | null;
  at: string;
}

/** Everything the tools do, as plain functions. `caller` is the chat id
 *  the request came from (null for a request with no chat, e.g. tests). */
export interface PopbotToolHandlers {
  listChats(input: { includeClosed: boolean; host?: string }, caller: string | null): ChatSummary[] | ToolFailure;
  listHosts(caller: string | null): Promise<HostSummary[]>;
  createChat(
    input: { name: string; host?: string; repoId?: string; workspace: 'slot' | 'repo-root' | 'cloud'; baseBranch?: string; branch?: string; agent?: 'claude' | 'codex'; firstMessage?: string },
    caller: string | null,
  ): Promise<{ chat: ChatSummary } | ToolFailure>;
  closeChat(input: { chatId: string; keepChanges: boolean }, caller: string | null): Promise<{ ok: true; chatId: string } | ToolFailure>;
  reopenChat(input: { chatId: string }, caller: string | null): Promise<{ chat: ChatSummary } | ToolFailure>;
  /** Mailboxes (src/main/mailbox/): a message goes into the receiver's
   *  mailbox, never its conversation — it is told only that mail waits. */
  sendToChat(
    input: { chatId: string; text?: string; summary: string; sender_name?: string },
    caller: string | null,
  ): Promise<{ messageId: string; to: string; delivered: 'interrupted' | 'mailbox' } | ToolFailure>;
  reply(
    input: { messageId: string; text?: string; summary: string; sender_name?: string },
    caller: string | null,
  ): Promise<{ messageId: string; to: string } | ToolFailure>;
  /** Mail any chat: into its inbox, a file attached or not — never
   *  interrupting it. */
  sendMail(
    input: { chatId: string; summary: string; text?: string; attach?: string; from?: string; sender_name?: string },
    caller: string | null,
  ): Promise<{ messageId: string; to: string; transferId?: string } | ToolFailure>;
  listMailbox(caller: string | null): { messages: MailListing[] } | ToolFailure;
  readMessage(input: { messageId: string }, caller: string | null): MailRead | ToolFailure;
  deleteMessages(input: { messageIds: string[] }, caller: string | null): { deleted: string[]; missing: string[] } | ToolFailure;
  startCodeReview(input: { prNumber: number; scm: 'git' | 'perforce' }, caller: string | null): Promise<{ chat: ChatSummary; existing: boolean } | ToolFailure>;
  openTicketChat(input: { ticket: string; repoId?: string; baseBranch?: string }, caller: string | null): Promise<{ chat: ChatSummary; existing: boolean } | ToolFailure>;
  getTranscript(
    input: { chatId?: string; from?: number; to?: number; includeTools: boolean; maxChars: number },
    caller: string | null,
  ): { chatId: string; text: string; count: number; total: number; truncated: boolean } | ToolFailure;
  searchTranscripts(
    input: {
      query: string; chatId?: string; allChats: boolean; includeClosed: boolean; mode: 'text' | 'fts';
      contextChars: number; maxResults: number; caseSensitive: boolean;
    },
    caller: string | null,
  ): { matches: TranscriptSearchHit[] } | ToolFailure;
  /** What search_chats' ticket: / cr: / chat: tags can name. */
  listRefs(caller: string | null): ChatRefs;
  /** Show a message in the app: focus its chat, scroll to the row. */
  goToMessage(input: { chatId: string; messageId: string }, caller: string | null): { ok: true } | ToolFailure;
  /** Offer a file to a chat on another machine (src/main/transfer/). */
  transferFile(input: { path: string; toChat: string; message?: string; from?: string; sender_name?: string }, caller: string | null): Promise<FileTransferSummary | ToolFailure>;
  acceptFileTransfer(input: { transferId: string; waitSeconds: number }, caller: string | null): Promise<FileTransferSummary | ToolFailure>;
  declineFileTransfer(input: { transferId: string; reason?: string }, caller: string | null): Promise<FileTransferSummary | ToolFailure>;
  getFileTransfer(input: { transferId: string; waitSeconds: number }, caller: string | null): Promise<FileTransferSummary | ToolFailure>;
  cancelFileTransfer(input: { transferId: string }, caller: string | null): Promise<FileTransferSummary | ToolFailure>;
  /** Bots: chats can see them and talk to them — not make, pause or
   *  kill them (a person does that, in the Bots tab). */
  listBots(input: { host?: string }, caller: string | null): Promise<BotSummary[] | ToolFailure>;
  messageBot(
    input: { bot: string; host?: string; text: string; summary: string; sender_name?: string; waitForReply: boolean; timeoutSeconds: number },
    caller: string | null,
  ): Promise<{ outcome: 'sent' | 'replied' | 'timeout' | 'needs-permission' | 'errored'; reply: string; entries: number; chatId: string } | ToolFailure>;
}

function text(value: unknown): { content: Array<{ type: 'text'; text: string }>; isError?: boolean } {
  if (value && typeof value === 'object' && 'error' in value && typeof (value as ToolFailure).error === 'string') {
    return { content: [{ type: 'text', text: `error: ${(value as ToolFailure).error}` }], isError: true };
  }
  return { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] };
}

async function guarded<T>(fn: () => T | Promise<T>): Promise<ReturnType<typeof text>> {
  try {
    return text(await fn());
  } catch (err) {
    return text({ error: err instanceof Error ? err.message : String(err) });
  }
}

/** A message's summary: what the person reading the receiving chat sees,
 *  the full message folded under it. One short sentence on one line. */
export const MESSAGE_SUMMARY = z.string().trim().min(1).max(50)
  .regex(/^[^\r\n]+$/, 'one line')
  .describe('Required. At most 50 characters on one line saying what this message is — short, casual, to the point, e.g. "Do you have build.log?" It is all the receiver sees until it opens the message, and may be the whole message.');

/** The sending agent's own name, when it has been given one. */
export const AGENT_NAME = z.string().trim().min(1).max(40).regex(/^[^\r\n]+$/, 'one line').optional()
  .describe('Your own name, if you have been given one (e.g. "Jim"). If you have one, always pass it: the person watching sees it as the sender instead of your chat\'s long name, and the receiving agent is told it.');

/** Register the popbot tools on an McpServer, bound to the calling chat. */
export function registerPopbotTools(server: McpServer, h: PopbotToolHandlers, caller: string | null): void {
  server.registerTool('list_chats', {
    title: 'List chats',
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: 'PopBot chats: id, name, status (idle/run/wait/err), agent, repo, branch, ticket, PR, whether it is a cloud chat, the PopBot host it runs on (null: this computer), which one is you (isCaller), and what each is to you (relationship): WORKER (you manage it), MANAGER (it manages you), or OTHER. Messages and files (send_to_chat, transfer_file) go only to your workers, whom the user decides; mail (send_mail, a file attached or not) goes to anyone. Closed chats whose agent is still running are listed too; the other closed (archived) chats on request. Bots are listed by list_bots, not here.',
    inputSchema: {
      includeClosed: z.boolean().default(false).describe('Also list closed/archived chats'),
      host: z.string().optional().describe('Only the chats on this PopBot host (a name or id from list_hosts), or "local" for this computer\'s'),
    },
  }, async ({ includeClosed, host }) => guarded(() => h.listChats({ includeClosed, ...(host ? { host } : {}) }, caller)));

  server.registerTool('list_bots', {
    title: 'List bots',
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: 'Bots: chats a PopBot host runs on its own, woken by triggers (GitHub pull requests, schedules). For each: id, name, host, state (idle/working/paused/error, offline when its host is unreachable), the GitHub account it acts as, its triggers, the pull requests it is watching, and its chatId — read what it has been doing with get_chat_transcript. Bots are not in list_chats.',
    inputSchema: {
      host: z.string().optional().describe('Only the bots on this PopBot host (a name or id from list_hosts)'),
    },
  }, async ({ host }) => guarded(() => h.listBots(host ? { host } : {}, caller)));

  server.registerTool('message_bot', {
    title: 'Message a bot',
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    description: 'Send a message to a bot. It arrives in the bot’s chat attributed to you, as a turn of its own (queued behind any work it is doing). A bot cannot message chats: with waitForReply it waits for the bot’s turn to finish and returns what it said; without, read its chat later with get_chat_transcript. Outcomes as for send_to_chat.',
    inputSchema: {
      bot: z.string().describe('The bot’s id or name, from list_bots'),
      host: z.string().optional().describe('Its host, when two hosts have a bot of that name'),
      text: z.string().min(1),
      summary: MESSAGE_SUMMARY,
      sender_name: AGENT_NAME,
      waitForReply: z.boolean().default(false),
      timeoutSeconds: z.number().int().min(5).max(1800).default(300),
    },
  }, async (input) => guarded(() => h.messageBot(input, caller)));

  server.registerTool('list_hosts', {
    title: 'List hosts',
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: 'The PopBot hosts — other machines running popbot-host that chats can run on (see create_chat\'s host; list_chats with host lists the chats on one). Each is asked now: whether it is reachable, its version, whether it has Claude and Codex, its repositories (ids to pass as create_chat\'s repoId with that host), and how many open chats run there.',
    inputSchema: {},
  }, async () => guarded(() => h.listHosts(caller)));

  server.registerTool('create_chat', {
    title: 'Create a chat',
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    description: 'Create a new PopBot chat with its own agent. workspace "slot" gives it a fresh git worktree on a new branch off baseBranch; "repo-root" runs it at the repository root with no branch; "cloud" runs it on Anthropic Managed Agents in a cloud sandbox that keeps working after PopBot quits (Claude only; needs an API key in Preferences). With host, the chat runs on that PopBot host instead of this computer, in one of the host\'s repositories (a worktree for "slot", the root for "repo-root") or, with no repoId, a scratch folder there. Optionally send it a first message right away (it runs in the background — use send_to_chat to wait for an answer).',
    inputSchema: {
      name: z.string().min(1).describe('Chat name (also seeds the branch name for a slot chat)'),
      host: z.string().optional().describe('Run on this PopBot host — a name or id from list_hosts. Default: this computer'),
      repoId: z.string().optional().describe('Repository id from list_chats / PopBot Preferences, or with host one of list_hosts\' repos for it; defaults to the last one used (none with host: a scratch folder)'),
      workspace: z.enum(['slot', 'repo-root', 'cloud']).default('repo-root'),
      baseBranch: z.string().optional().describe('Slot chats: the branch to start from (default: the repo default base)'),
      branch: z.string().optional().describe('Slot chats: the branch name to create (default: derived from the name)'),
      agent: z.enum(['claude', 'codex']).optional().describe('Default: the last agent used in PopBot'),
      firstMessage: z.string().optional().describe('Sent to the new chat immediately, without waiting for the reply'),
    },
  }, async (input) => guarded(() => h.createChat(input, caller)));

  server.registerTool('close_chat', {
    title: 'Close (archive) a chat',
    // Not destructive: a close keeps the chat and (by default) its work,
    // and reopen_chat undoes it. Codex refuses destructive-annotated
    // tools outright under its `never` approval policy.
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    description: 'Close a chat: its agent session ends and its slot is released. A slot chat’s work is kept on its branch (keepChanges true, the default) or discarded. You cannot close the chat you are running in.',
    inputSchema: {
      chatId: z.string(),
      keepChanges: z.boolean().default(true).describe('Keep uncommitted changes with the chat’s branch so a reopen restores them'),
    },
  }, async (input) => guarded(() => h.closeChat(input, caller)));

  server.registerTool('reopen_chat', {
    title: 'Reopen an archived chat',
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    description: 'Reopen a closed chat: a slot chat gets a workspace again with its branch and saved changes restored, and its agent resumes with its full history.',
    inputSchema: { chatId: z.string() },
  }, async (input) => guarded(() => h.reopenChat(input, caller)));

  server.registerTool('send_to_chat', {
    title: 'Message another chat',
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    description: 'Message one of your workers — a chat you manage (list_chats relationship WORKER). It goes into that agent’s mailbox, never its conversation, and the agent is interrupted at once with its summary; it reads the rest when it chooses (read_message). Does not wait: its answer comes to YOUR inbox later (you are told how many wait there, every so often — list_mailbox shows them). Messages expire five minutes after they arrive. A summary alone may be the whole message (leave text out). Anyone else — your manager included — you write mail to (send_mail); a message to you, you answer with reply.',
    inputSchema: {
      chatId: z.string(),
      summary: MESSAGE_SUMMARY,
      text: z.string().optional().describe('The message itself; leave out when the summary says it all'),
      sender_name: AGENT_NAME,
    },
  }, async (input) => guarded(() => h.sendToChat(input, caller)));

  server.registerTool('send_mail', {
    title: 'Mail any chat',
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    description: 'Leave mail in any chat’s inbox (list_chats shows them) — with a file attached, if you like. It never interrupts that agent: it is told every so often how many messages wait, and reads them when it chooses (list_mailbox). An attached file waits to be accepted from there (accept_file_transfer), and lands in ~/popbot/sent_files on its machine. Mail expires five minutes after it arrives; an attached file’s offer, in an hour. A summary alone may be the whole mail.',
    inputSchema: {
      chatId: z.string(),
      summary: MESSAGE_SUMMARY,
      text: z.string().optional().describe('The mail itself; leave out when the summary says it all'),
      attach: z.string().optional().describe('A file to attach: its path on the machine you run on (or `from`), absolute or starting with ~'),
      from: z.string().optional().describe('The machine the attached file is on, when not yours: "this computer" or a host name'),
      sender_name: AGENT_NAME,
    },
  }, async (input) => guarded(() => h.sendMail(input, caller)));

  server.registerTool('list_mailbox', {
    title: 'See your mailbox',
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: 'The messages other chats sent you, answers to yours, and mail, newest first: id, who from — and what they are to you (relationship: WORKER, MANAGER or OTHER) — its summary (at most 50 characters), whether it has a body, when it expires, whether you have read it. Every message is gone five minutes after it arrived. Decide from the summary: read what matters (read_message), delete the rest (delete_message).',
    inputSchema: {},
  }, async () => guarded(() => h.listMailbox(caller)));

  server.registerTool('read_message', {
    title: 'Read a message',
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    description: 'Open a message in your mailbox: its full text (if it has any) and what it answers. Marks it read. Answer it with reply.',
    inputSchema: { messageId: z.string() },
  }, async (input) => guarded(() => h.readMessage(input, caller)));

  server.registerTool('reply', {
    title: 'Answer a message',
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    description: 'Answer a message in your mailbox. The answer goes to the sender’s mailbox; it is not interrupted by it. A summary alone may be the whole answer.',
    inputSchema: {
      messageId: z.string(),
      summary: MESSAGE_SUMMARY,
      text: z.string().optional().describe('The answer itself; leave out when the summary says it all'),
      sender_name: AGENT_NAME,
    },
  }, async (input) => guarded(() => h.reply(input, caller)));

  server.registerTool('delete_message', {
    title: 'Delete messages',
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    description: 'Delete messages from your mailbox, read or not — anything the summary told you enough about. You stop being reminded of them.',
    inputSchema: { messageIds: z.array(z.string()).min(1) },
  }, async (input) => guarded(() => h.deleteMessages(input, caller)));

  server.registerTool('start_code_review', {
    title: 'Start a code review chat',
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    description: 'Open a review chat for a pull request (GitHub, by number) or a Helix Swarm review (scm "perforce", by id), the same way PopBot’s Reviews list does: a repo-root chat named "[CR] PR #n · title" that is sent the configured start-review prompt. Returns the existing chat if one already reviews that PR.',
    inputSchema: {
      prNumber: z.number().int().positive(),
      scm: z.enum(['git', 'perforce']).default('git'),
    },
  }, async (input) => guarded(() => h.startCodeReview(input, caller)));

  server.registerTool('open_ticket_chat', {
    title: 'Open a chat for a ticket',
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    description: 'Open a work chat for an issue from the configured tracker (Linear/Jira/GitHub identifier such as ENG-123): a slot chat on a "<you>/<ticket>-<slug>" branch, sent the configured start-ticket prompt with the ticket’s description, and the ticket moved to In Progress. Returns the existing chat if one is already open (or reopens a closed one).',
    inputSchema: {
      ticket: z.string().min(1).describe('The ticket identifier, e.g. ENG-123 or owner/repo#42'),
      repoId: z.string().optional(),
      baseBranch: z.string().optional(),
    },
  }, async (input) => guarded(() => h.openTicketChat(input, caller)));

  server.registerTool('get_chat_transcript', {
    title: 'Read a chat’s transcript',
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: 'The messages of a chat (yours when chatId is omitted) as numbered entries: "#index role @ time" then the text; tool calls are summarized. Use from/to (entry indices, inclusive) to read a part; the result says the total so you can page.',
    inputSchema: {
      chatId: z.string().optional().describe('Default: the chat you are running in'),
      from: z.number().int().min(0).optional(),
      to: z.number().int().min(0).optional(),
      includeTools: z.boolean().default(false).describe('Include tool calls and their results'),
      maxChars: z.number().int().min(1000).max(200_000).default(40_000),
    },
  }, async (input) => guarded(() => h.getTranscript(input, caller)));

  server.registerTool('search_chats', {
    title: 'Search chat transcripts',
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: 'Full-text search over chat transcripts — what the user and the agent wrote; tool calls and their output (command output, patches) only with from:tool, system notes with from:system. Scope: your chat by default, another with chatId, every open chat with allChats, or the whole archive with includeClosed. Indexed (trigram), so a fragment of an identifier or error message is enough — the query is a case-insensitive substring, 3+ characters. Filter tags in the query: ticket:ENG-123 (or bare ticket: for any ticket chat), cr:67 (or cr:), last:week | last:month | last:3d, from:user | from:agent | from:tool | from:system (comma list), tool:Bash, agent:codex, in:archive | in:open, chat:login+bug (every +-joined word must be in the chat name) or chat:<chat id> for one chat, repo:<id>; tags alone (no text) list the newest matching entries. Each hit comes with the text around it, the chat, and the entry index to read more with get_chat_transcript. Best matches first.',
    inputSchema: {
      query: z.string().min(1),
      chatId: z.string().optional().describe('Search only this chat (default: the chat you are running in)'),
      allChats: z.boolean().default(false).describe('Search every open chat'),
      includeClosed: z.boolean().default(false).describe('Search every chat, archived ones included (implies allChats)'),
      mode: z.enum(['text', 'fts']).default('text').describe('text: a literal substring; fts: FTS5 syntax — "a phrase", AND, OR, NOT, NEAR(a b)'),
      contextChars: z.number().int().min(0).max(2000).default(200),
      maxResults: z.number().int().min(1).max(200).default(20),
      caseSensitive: z.boolean().default(false).describe('text mode only: drop hits whose case differs'),
    },
  }, async (input) => guarded(() => h.searchTranscripts(input, caller)));

  server.registerTool('list_refs', {
    title: 'List the tickets, PRs and chats a search can name',
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: 'The values search_chats’ tags can take: every ticket key (ticket:ENG-123), PR / review number (cr:67) and chat (chat:<id>, shown with its name and whether it is archived) on a chat PopBot knows, most recently active first.',
    inputSchema: {},
  }, async () => guarded(() => h.listRefs(caller)));

  server.registerTool('go_to_message', {
    title: 'Show a message in the app',
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    description: 'Bring a message in front of the user: PopBot focuses its chat — reopening it from the archive if needed — and scrolls the transcript to that message, highlighting it. Use the chatId and messageId of a search_chats hit (or an entry from get_chat_transcript). Nothing is sent to the chat.',
    inputSchema: {
      chatId: z.string(),
      messageId: z.string(),
    },
  }, async (input) => guarded(() => h.goToMessage(input, caller)));

  server.registerTool('transfer_file', {
    title: 'Offer a file to a chat on another machine',
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    description: 'Offer a file to another chat\'s agent on another machine (this computer or a PopBot host — list_chats shows where each chat runs). Nothing moves yet: that agent is told what you are offering, with your message, and accepts (accept_file_transfer) or declines. Accepted, it goes to ~/popbot/sent_files on that chat\'s machine — any size: streamed, resumed after a dropped connection, verified by SHA-256 — and that agent is told where it landed. You are told if it is declined, fails, or goes unanswered for an hour. Returns the transferId; get_file_transfer follows it.',
    inputSchema: {
      path: z.string().describe('The file, on the machine you run on (or `from`): absolute, or starting with ~'),
      toChat: z.string().describe('The chat id whose agent the file is for'),
      message: z.string().optional().describe('What the file is, and why you are sending it'),
      from: z.string().optional().describe('The machine the file is on, when not yours: "this computer" or a host name'),
      sender_name: AGENT_NAME,
    },
  }, async (input) => guarded(() => h.transferFile(input, caller)));

  server.registerTool('accept_file_transfer', {
    title: 'Accept a file offered to you',
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    description: 'Take a file another chat offered you (its message gave the transferId). It goes to ~/popbot/sent_files on the machine you run on, under its own name (numbered if that name is taken). Waits up to waitSeconds for it to arrive; you are also told when it has.',
    inputSchema: {
      transferId: z.string(),
      waitSeconds: z.number().int().min(0).max(50).default(20),
    },
  }, async (input) => guarded(() => h.acceptFileTransfer(input, caller)));

  server.registerTool('decline_file_transfer', {
    title: 'Decline a file offered to you',
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    description: 'Turn down a file another chat offered you. The sender is told, with your reason.',
    inputSchema: {
      transferId: z.string(),
      reason: z.string().optional(),
    },
  }, async (input) => guarded(() => h.declineFileTransfer(input, caller)));

  server.registerTool('get_file_transfer', {
    title: 'Check on a file transfer',
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: 'Where a file transfer stands: offered (waiting for the other agent), moving (bytes sent, resuming after a drop), or done — where it landed and its SHA-256 — or why not. While it moves, waits up to waitSeconds for it to finish.',
    inputSchema: {
      transferId: z.string(),
      waitSeconds: z.number().int().min(0).max(50).default(20),
    },
  }, async (input) => guarded(() => h.getFileTransfer(input, caller)));

  server.registerTool('cancel_file_transfer', {
    title: 'Cancel a file transfer',
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    description: 'Withdraw an offer, or stop a transfer that is moving. What had arrived is thrown away; nothing already in sent_files is touched. Either chat may.',
    inputSchema: { transferId: z.string() },
  }, async (input) => guarded(() => h.cancelFileTransfer(input, caller)));


}

export interface PopbotMcpServer {
  port: number;
  secret: string;
  urlFor(chatId: string): string;
  close(): Promise<void>;
}

const PATH_RE = /^\/mcp\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)\/?$/;

/** Start the HTTP server. `port` 0 (default) picks a free one. */
export async function startPopbotMcpServer(
  handlers: PopbotToolHandlers,
  opts: { port?: number; version?: string } = {},
): Promise<PopbotMcpServer> {
  const secret = randomBytes(12).toString('base64url');
  const version = opts.version ?? '0';
  const http: Server = createServer((req, res) => {
    void handle(req, res).catch((err) => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
      }
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: err instanceof Error ? err.message : String(err) }, id: null }));
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const m = PATH_RE.exec(req.url ?? '');
    if (!m || m[1] !== secret) {
      res.writeHead(404).end();
      return;
    }
    const caller = m[2] === '_' ? null : m[2];
    const server = new McpServer({ name: 'popbot', version });
    registerPopbotTools(server, handlers, caller);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  }

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(opts.port ?? 0, '127.0.0.1', () => {
      http.off('error', reject);
      resolve();
    });
  });
  const addr = http.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    port,
    secret,
    urlFor: (chatId) => `http://127.0.0.1:${port}/mcp/${secret}/${chatId || '_'}`,
    close: () => new Promise<void>((resolve) => { http.close(() => resolve()); http.closeAllConnections?.(); }),
  };
}
