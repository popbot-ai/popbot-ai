/**
 * The popbot MCP tools, for real: what server.ts exposes, implemented
 * against PopBot's DB, its chat workspace code and AgentHost. Each tool
 * does the same thing the renderer does for the same action — a review
 * chat from here is the review chat the Reviews list would have made,
 * template and all — and tells the renderer afterwards (`chats-changed`).
 */
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import type { CreateChatInput, CreateChatResult } from '@shared/ipc';
import { type CrossChatOrigin,
  CLAUDE_REASONING_EFFORTS,
  DEFAULT_CLAUDE_REASONING_EFFORT,
  DEFAULT_CODEX_REASONING_EFFORT,
  closestReasoningEffort,
  codexReasoningEffortsForModel,
  normalizeClaudeModel,
  normalizeCodexModel,
  type ChatRecord,
  type HostRecord,
} from '@shared/persistence';
import type { HostWorkspaceKind } from '@shared/hostProtocol';
import { DEFAULT_SOURCE_CONTROL, SOURCE_CONTROL_PROVIDERS } from '@shared/sourceControl';
import {
  DEFAULT_START_CL_REVIEW_TEMPLATE,
  DEFAULT_START_CODE_REVIEW_TEMPLATE,
  DEFAULT_START_TICKET_TEMPLATE,
  expandTemplate,
} from '@shared/templates';
import { AgentHost } from '../agents/AgentHost';
import { probeHost } from '../agents/hostClient';
import { dlog } from '../diagLog';
import { closeChatWithWorkspace, createChatWithWorkspace, reopenChatWithWorkspace } from '../ipc/chats';
import { getChat, listChatRefs, listClosedChats, listOpenChats } from '../persistence/chats';
import { listHosts } from '../persistence/hosts';
import { countMessages, getMessage, listMessagesRange } from '../persistence/messages';
import { getRepo, listRepos } from '../persistence/repos';
import { withLiveness } from '../ipc/closedLiveness';
import { desktopMailbox } from '../mailbox/desktopMailbox';
import { relation } from '../mailbox/relations';
import { mailListing } from '../mailbox/mailbox';
import type { Relationship } from './server';
import { getSetting } from '../persistence/settings';
import { getReviewByNumber } from '../reviews';
import { getSourceControlProvider } from '../scm';
import { activeTicketSource } from '../tickets/registry';
import type { BotSummary, ChatSummary, FileTransferSummary, HostSummary, PopbotToolHandlers, ToolFailure } from './server';
import {
  acceptFileTransfer,
  cancelFileTransfer,
  declineFileTransfer,
  fileName,
  getFileTransfer,
  offerFileTransfer,
  whenFinished,
  type FileTransferInfo,
} from '../transfer/jobs';
import { botChat, botListings } from '../ipc/bots';
import { searchTranscripts } from '../search/transcriptSearch';
import { renderTranscript, transcriptEntries } from './transcript';

const CLOSED_LOOKBACK = 500;

function fail(error: string): ToolFailure {
  return { error };
}

function summarize(chat: ChatRecord, caller: string | null, closed: boolean): ChatSummary {
  return {
    id: chat.id,
    name: chat.name,
    status: chat.status,
    agent: chat.agent,
    // A host chat's repo is on the host; the local row holds a placeholder.
    repoId: chat.host?.repoId ?? chat.repoId,
    branch: chat.branch,
    ticket: chat.ticket,
    pr: chat.pr,
    cloud: !!chat.cloud,
    host: chat.host?.hostName ?? null,
    closed,
    lastActiveAt: chat.lastActiveAt,
    isCaller: chat.id === caller,
    relationship: toRelationship(caller ? relation(caller, chat.id) : null),
  };
}

/** The sender's own name, when it gave one (`sender_name`). */
function withName(given: string | undefined): { agentName?: string } {
  const agentName = given?.trim();
  return agentName ? { agentName } : {};
}

function toRelationship(rel: 'worker' | 'manager' | null): Relationship {
  return rel === 'worker' ? 'WORKER' : rel === 'manager' ? 'MANAGER' : 'OTHER';
}

function isOpen(chatId: string): boolean {
  return listOpenChats().some((c) => c.id === chatId);
}

function findByPr(prNumber: number): { chat: ChatRecord; closed: boolean } | null {
  const open = listOpenChats().find((c) => c.pr === prNumber);
  if (open) return { chat: open, closed: false };
  const closed = listClosedChats(CLOSED_LOOKBACK).find((c) => c.pr === prNumber);
  return closed ? { chat: closed, closed: true } : null;
}

function findByTicket(ticket: string): { chat: ChatRecord; closed: boolean } | null {
  const open = listOpenChats().find((c) => c.ticket === ticket);
  if (open) return { chat: open, closed: false };
  const closed = listClosedChats(CLOSED_LOOKBACK).find((c) => c.ticket === ticket);
  return closed ? { chat: closed, closed: true } : null;
}

function describeCreateFailure(r: Exclude<CreateChatResult, { ok: true }>): string {
  switch (r.reason) {
    case 'slots-not-configured': return 'the repository has no slots configured (PopBot Preferences ▸ Repositories)';
    case 'git-not-configured': return 'no repository is configured';
    case 'host-not-found': return 'that host is no longer configured (PopBot Preferences ▸ Hosts)';
    case 'slot-taken': return `slot ${r.slotId} is taken`;
    case 'no-free-slot': return 'no free slot — close a chat first, or use workspace "repo-root"';
    case 'worktree-failed': return `workspace setup failed: ${r.message}`;
  }
}

/** The renderer's "last agent config + effort defaults" for a new chat. */
function agentDefaults(context: 'general' | 'codeReview'): Pick<CreateChatInput, 'agent' | 'claudeModel' | 'claudeReasoningEffort' | 'codexModel' | 'codexReasoningEffort'> {
  const last = getSetting<{ agent?: string; claudeModel?: string; codexModel?: string }>('chatCreate.lastAgentConfig') ?? {};
  const d = getSetting<{
    claudeReasoningEffort?: string; codexReasoningEffort?: string;
    codeReviewClaudeReasoningEffort?: string; codeReviewCodexReasoningEffort?: string;
  }>('agent.effortDefaults') ?? {};
  const codexModel = normalizeCodexModel(last.codexModel);
  return {
    agent: last.agent === 'codex' ? 'codex' : 'claude',
    claudeModel: normalizeClaudeModel(last.claudeModel),
    codexModel,
    claudeReasoningEffort: closestReasoningEffort(
      context === 'codeReview' ? d.codeReviewClaudeReasoningEffort : d.claudeReasoningEffort,
      CLAUDE_REASONING_EFFORTS,
      DEFAULT_CLAUDE_REASONING_EFFORT,
    ),
    codexReasoningEffort: closestReasoningEffort(
      context === 'codeReview' ? d.codeReviewCodexReasoningEffort : d.codexReasoningEffort,
      codexReasoningEffortsForModel(codexModel),
      DEFAULT_CODEX_REASONING_EFFORT,
    ),
  };
}

async function branchUsername(): Promise<string> {
  const override = getSetting<{ username?: string }>('git')?.username?.trim();
  if (override) return override;
  try {
    return (await getSourceControlProvider().deriveUsername(homedir())) || 'pop';
  } catch {
    return 'pop';
  }
}

function slugify(text: string, maxWords = 6): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, maxWords)
    .join('-')
    .replace(/-+/g, '-');
}

function lastRepoId(): string {
  return getSetting<string>('chatCreate.lastRepoId') || 'app';
}

function templates(): Record<string, string | undefined> {
  return getSetting<Record<string, string | undefined>>('templates') ?? {};
}

function priorityLabel(p: number): string {
  return ({ 1: 'urgent', 2: 'high', 3: 'med', 4: 'low' } as Record<number, string>)[p] ?? '';
}

function sendInBackground(chatId: string, text: string, origin?: CrossChatOrigin): void {
  void AgentHost.send(chatId, text, undefined, origin).catch((err) => {
    dlog('mcp.popbot.send-failed', { chatId, error: err instanceof Error ? err.message : String(err) });
  });
}

function changed(chatId: string, reason: 'created' | 'closed' | 'reopened'): void {
  AgentHost.emit({ type: 'chats-changed', chatId, reason, ts: Date.now() });
}

type CreateChatToolInput = Parameters<PopbotToolHandlers['createChat']>[0];

function newChatAgent(input: CreateChatToolInput): Pick<CreateChatInput, 'agent' | 'claudeModel' | 'claudeReasoningEffort' | 'codexModel' | 'codexReasoningEffort'> {
  return { ...agentDefaults('general'), ...(input.agent ? { agent: input.agent } : {}) };
}

async function createHere(input: CreateChatToolInput): Promise<CreateChatResult | ToolFailure> {
  const repoId = input.repoId?.trim() || lastRepoId();
  const repo = getRepo(repoId);
  if (!repo) {
    const known = listRepos().map((r) => r.id).join(', ') || 'none configured';
    return fail(`unknown repository "${repoId}" (known: ${known})`);
  }
  const name = input.name.trim();
  const base: CreateChatInput = { name, type: 'lite', repoId, ...newChatAgent(input) };
  if (input.workspace === 'cloud') {
    return createChatWithWorkspace({ ...base, agent: 'claude', cloud: true });
  }
  if (input.workspace === 'slot') {
    const isPerforce = (repo.scm ?? 'git') === 'perforce';
    const branch = input.branch?.trim() || `${await branchUsername()}/${slugify(name) || 'chat'}`;
    return createChatWithWorkspace({
      ...base,
      allocateSlot: true,
      branch,
      baseBranch: isPerforce ? 'latest' : (input.baseBranch?.trim() || repo.defaultBase || 'main'),
    });
  }
  return createChatWithWorkspace(base);
}

/** A chat on a PopBot host: in one of its repos (a worktree for "slot",
 *  the root for "repo-root") or, with no repo, a scratch folder there.
 *  The host checks the repo when it makes the workspace. */
async function createOnHost(input: CreateChatToolInput, hostRef: string): Promise<CreateChatResult | ToolFailure> {
  if (input.workspace === 'cloud') return fail('a chat runs on a host or in the cloud, not both');
  const host = findHost(hostRef);
  if (!host) return unknownHost(hostRef);
  const name = input.name.trim();
  const repoId = input.repoId?.trim() || null;
  const kind: HostWorkspaceKind = !repoId ? 'scratch' : input.workspace === 'slot' ? 'worktree' : 'root';
  return createChatWithWorkspace({
    name,
    type: 'lite',
    ...newChatAgent(input),
    host: {
      hostId: host.id,
      repoId,
      kind,
      branch: kind === 'worktree' ? (input.branch?.trim() || `${await branchUsername()}/${slugify(name) || 'chat'}`) : null,
      baseBranch: input.baseBranch?.trim() || null,
    },
  });
}

/** A host by id or name, ignoring case. */
function findHost(ref: string): HostRecord | null {
  const want = ref.trim().toLowerCase();
  return listHosts().find((h) => h.id.toLowerCase() === want || h.name.toLowerCase() === want) ?? null;
}

function unknownHost(ref: string): ToolFailure {
  const known = listHosts().map((h) => h.name).join(', ') || 'none configured';
  return fail(`unknown host "${ref}" (known: ${known}; add hosts in PopBot Preferences ▸ Hosts)`);
}

// ---- File transfers (transfer_file and friends; src/main/transfer/).

/** The machine a chat runs on, as the transfer tools name machines. */
function machineOfChat(chat: ChatRecord | null): string {
  return chat?.host?.hostName ?? 'this computer';
}

function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let n = bytes / 1024;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i += 1;
  }
  return `${n.toFixed(n < 10 ? 1 : 0)} ${units[i]}`;
}

function transferSummary(t: FileTransferInfo): FileTransferSummary {
  return {
    transferId: t.id,
    from: t.from,
    fromPath: t.fromPath,
    to: t.to,
    fromChat: t.fromChatId ? getChat(t.fromChatId)?.name ?? t.fromChatId : null,
    toChat: getChat(t.toChatId)?.name ?? t.toChatId,
    destPath: t.destPath,
    state: t.phase,
    bytes: t.done,
    size: t.size,
    percent: t.size > 0 ? Math.floor((t.done * 100) / t.size) : t.phase === 'done' ? 100 : 0,
    attempt: t.attempt,
    sha256: t.sha256,
    error: t.error,
  };
}

/** A note to a chat about a transfer, attributed to the chat at the other end. */
/**
 * A message to a chat about a file (an offer, how a transfer went), from
 * the chat at the other end: into its mailbox, like any message between
 * chats (src/main/mailbox/). An offer interrupts its receiver, as a new
 * message does; how a transfer went is a note it hears about in time.
 */
function tellChat(
  chatId: string | null,
  text: string,
  fromChatId: string | null,
  summary: string,
  opts: { interrupt?: boolean; senderName?: string } = {},
): void {
  if (!chatId || !getChat(chatId)) return;
  const input = { to: chatId, from: fromChatId, senderName: opts.senderName?.trim() || null, summary, body: text };
  const failed = (err: unknown): void => dlog('mcp.popbot.mail-failed', { to: chatId, error: err instanceof Error ? err.message : String(err) });
  if (opts.interrupt) void desktopMailbox().send(input).catch(failed);
  else {
    try {
      desktopMailbox().post(input);
    } catch (err) {
      failed(err);
    }
  }
}

/** Transfers whose arrival the recipient already saw in its accept call. */
const arrivalSeen = new Set<string>();

/** Tell each end how a transfer ended. Declines are told by the decline
 *  itself (with its reason); lapsed offers by the expiry. */
function followTransfer(id: string): void {
  void whenFinished(id).then((t) => {
    if (!t) return;
    const name = fileName(t.fromPath);
    const toName = getChat(t.toChatId)?.name ?? t.toChatId;
    if (t.phase === 'done') {
      if (!arrivalSeen.delete(t.id)) {
        tellChat(t.toChatId, `The file "${name}" has arrived: ${t.destPath} (${humanSize(t.size)}, SHA-256 ${t.sha256}).`, t.fromChatId, `${name} arrived.`);
      }
      tellChat(t.fromChatId, `"${name}" was delivered to chat "${toName}" — ${t.destPath} on ${t.to}.`, t.toChatId, `${name} was delivered to ${toName}.`);
    } else if (t.phase === 'failed') {
      tellChat(t.fromChatId, `Sending "${name}" to chat "${toName}" failed: ${t.error}`, t.toChatId, `Sending ${name} to ${toName} failed.`);
      tellChat(t.toChatId, `The file "${name}" did not arrive: ${t.error}`, t.fromChatId, `${name} did not arrive.`);
    } else if (t.phase === 'cancelled') {
      tellChat(t.fromChatId, `The transfer of "${name}" to chat "${toName}" was cancelled.`, t.toChatId, `Sending ${name} to ${toName} was cancelled.`);
      tellChat(t.toChatId, `The transfer of "${name}" was cancelled.`, t.fromChatId, `${name} was cancelled.`);
    }
  });
}

/** Rows get_chat_transcript reads per call. */
const TRANSCRIPT_WINDOW = 2_000;

export function createPopbotToolHandlers(): PopbotToolHandlers {
  return {
    listChats({ includeClosed, host }, caller) {
      let keep = (_c: ChatRecord): boolean => true;
      if (host?.trim().toLowerCase() === 'local') {
        keep = (c) => !c.host;
      } else if (host) {
        const record = findHost(host);
        if (!record) return unknownHost(host);
        keep = (c) => c.host?.hostId === record.id;
      }
      // Bots have list_bots.
      const notBot = (c: ChatRecord): boolean => keep(c) && !c.host?.botId;
      // Every agent: the open chats, and closed ones whose agent is still
      // up on its host or in the cloud — the rest of the closed ones on
      // request. What each is to the caller is marked (relationship).
      const open = listOpenChats().filter(notBot).map((c) => summarize(c, caller, false));
      const closedAll = withLiveness(listClosedChats(200)).filter(notBot);
      const closed = closedAll.filter((c) => includeClosed || c.liveElsewhere).map((c) => summarize(c, caller, true));
      return [...open, ...closed];
    },

    async listBots({ host }) {
      let listings = await botListings(true);
      if (host) {
        const record = findHost(host);
        if (!record) return unknownHost(host);
        listings = listings.filter((l) => l.hostId === record.id);
      }
      return listings.flatMap((l) => l.bots.map((b): BotSummary => ({
        id: b.id,
        name: b.name,
        host: l.hostName,
        hostReachable: l.reachable,
        chatId: b.chatId,
        state: l.reachable ? b.state : 'offline',
        githubLogin: b.githubLogin,
        triggers: b.triggers.map((t) => (t.kind === 'github' ? { github: t.repo, labels: t.labels } : t.kind === 'cron' ? { schedule: t.schedule } : { kind: t.kind })),
        watching: b.watching.map((pr) => ({ repo: pr.repo, number: pr.number, title: pr.title, ci: pr.ci, decision: pr.decision })),
        lastError: b.lastError,
      })));
    },

    async messageBot({ bot: wanted, host, text, summary, sender_name, waitForReply, timeoutSeconds }, caller) {
      let listings = await botListings(false);
      if (host) {
        const record = findHost(host);
        if (!record) return unknownHost(host);
        listings = listings.filter((l) => l.hostId === record.id);
      }
      const key = wanted.trim().toLowerCase();
      const matches = listings.flatMap((l) => l.bots
        .filter((b) => b.id.toLowerCase() === key || b.name.toLowerCase() === key)
        .map((b) => ({ listing: l, bot: b })));
      if (matches.length === 0) return fail(`no bot "${wanted}"${host ? ` on ${host}` : ''}; list_bots names them`);
      if (matches.length > 1) return fail(`"${wanted}" is a bot on ${matches.map((m) => m.listing.hostName).join(' and ')}; say which with host`);
      const { listing, bot } = matches[0];
      if (!listing.reachable) return fail(`${bot.name}'s host ${listing.hostName} is not reachable${listing.error ? ` (${listing.error})` : ''}; the bot is not running`);
      const chat = botChat(listing.hostId, bot);
      if (!chat) return fail(`could not reach ${bot.name}'s chat`);
      const origin: CrossChatOrigin = {
        chatId: caller ?? '',
        chatName: (caller && getChat(caller)?.name) || caller || 'a chat',
        waiting: waitForReply,
        summary: summary.trim(),
        ...withName(sender_name),
        // A message that does not wait can be answered later — once, by
        // this id. A caller with no chat cannot be answered at all.
        ...(!waitForReply && caller ? { replyId: `r_${randomBytes(8).toString('hex')}` } : {}),
      };
      if (!waitForReply) {
        sendInBackground(chat.id, text, origin);
        dlog('mcp.popbot.messageBot', { by: caller, bot: bot.id, host: listing.hostName, wait: false });
        return { outcome: 'sent', reply: '', entries: 0, chatId: chat.id };
      }
      const { outcome, messages, reason } = await AgentHost.sendAndWait(chat.id, text, timeoutSeconds * 1000, origin);
      const entries = transcriptEntries(messages, { includeTools: false });
      const reply = entries.filter((e) => e.role === 'agent').map((e) => e.text).join('\n\n');
      dlog('mcp.popbot.messageBot', { by: caller, bot: bot.id, host: listing.hostName, outcome, replyChars: reply.length, reason });
      return { outcome, reply, entries: messages.length, chatId: chat.id };
    },

    async listHosts() {
      const open = listOpenChats();
      return Promise.all(listHosts().map(async (host): Promise<HostSummary> => {
        const openChats = open.filter((c) => c.host?.hostId === host.id).length;
        try {
          const info = await probeHost(host);
          return {
            id: host.id,
            name: host.name,
            openChats,
            reachable: true,
            version: info.version,
            claude: info.claude.ok,
            codex: info.codex.ok,
            repos: info.repos.map((r) => ({ id: r.id, defaultBase: r.defaultBase, mode: r.mode, slotCount: r.slotCount })),
          };
        } catch (err) {
          return { id: host.id, name: host.name, openChats, reachable: false, error: err instanceof Error ? err.message : String(err) };
        }
      }));
    },

    async createChat(input, caller) {
      const result = input.host ? await createOnHost(input, input.host) : await createHere(input);
      if ('error' in result) return result;
      if (!result.ok) return fail(describeCreateFailure(result));
      dlog('mcp.popbot.create', { by: caller, chatId: result.chat.id, workspace: input.workspace, host: result.chat.host?.hostName ?? null });
      changed(result.chat.id, 'created');
      if (input.firstMessage?.trim()) sendInBackground(result.chat.id, input.firstMessage.trim());
      return { chat: summarize(result.chat, caller, false) };
    },

    async closeChat({ chatId, keepChanges }, caller) {
      if (chatId === caller) return fail('you cannot close the chat you are running in');
      const chat = getChat(chatId);
      if (!chat) return fail(`no chat ${chatId}`);
      if (!isOpen(chatId)) return fail(`chat ${chatId} is already closed`);
      await closeChatWithWorkspace(chatId, { stash: keepChanges });
      dlog('mcp.popbot.close', { by: caller, chatId, keepChanges });
      changed(chatId, 'closed');
      return { ok: true, chatId };
    },

    async reopenChat({ chatId }, caller) {
      const chat = getChat(chatId);
      if (!chat) return fail(`no chat ${chatId}`);
      if (isOpen(chatId)) return { chat: summarize(chat, caller, false) };
      const res = await reopenChatWithWorkspace(chatId);
      if (!res.ok) {
        return fail(res.reason === 'no-free-slot'
          ? 'no free slot to reopen it on — close a chat first'
          : res.reason === 'worktree-failed' ? `workspace setup failed: ${res.message}` : res.reason);
      }
      dlog('mcp.popbot.reopen', { by: caller, chatId });
      changed(chatId, 'reopened');
      return { chat: summarize(res.chat, caller, false) };
    },

    async sendToChat({ chatId, text, summary, sender_name }, caller) {
      if (chatId === caller) return fail('you cannot message the chat you are running in');
      const chat = getChat(chatId);
      if (!chat) return fail(`no chat ${chatId}`);
      if (chat.host?.botId) return fail(`${chat.name} is a bot; use message_bot`);
      if (!isOpen(chatId)) return fail(`chat ${chatId} is closed; reopen it first`);
      // Into its mailbox; it is told only that something waits.
      const sent = await desktopMailbox().send({ to: chatId, from: caller, senderName: sender_name ?? null, summary, body: text ?? null });
      dlog('mcp.popbot.sendToChat', { by: caller, chatId, messageId: sent.id, interrupted: sent.interrupted, bodyChars: text?.length ?? 0 });
      return { messageId: sent.id, to: chat.name, delivered: sent.interrupted ? 'interrupted' : 'mailbox' };
    },

    async sendMail({ chatId, summary, text, attach, from, sender_name }, caller) {
      if (chatId === caller) return fail('that is your own chat');
      const target = getChat(chatId);
      if (!target) return fail(`no chat ${chatId}`);
      if (target.host?.botId) return fail(`${target.name} is a bot; use message_bot`);
      if (!isOpen(target.id)) return fail(`chat ${target.name} is closed; reopen it first`);
      let body = text?.trim() || null;
      let transferId: string | undefined;
      if (attach?.trim()) {
        if (target.cloud) return fail(`${target.name} runs in the cloud, which files cannot be sent to`);
        const sender = caller ? getChat(caller) : null;
        const offer = await offerFileTransfer(
          { from: from ?? machineOfChat(sender), fromPath: attach.trim(), to: machineOfChat(target), fromChatId: caller, toChatId: target.id },
          (lapsed) => tellChat(caller, `Nobody accepted "${fileName(lapsed.fromPath)}" within an hour, so the offer to chat "${target.name}" lapsed.`, target.id, `Nobody took ${fileName(lapsed.fromPath)}; the offer lapsed.`),
        );
        followTransfer(offer.id);
        transferId = offer.id;
        body = `${body ? `${body}\n\n` : ''}Attached: "${fileName(offer.fromPath)}" (${humanSize(offer.size)}) from ${offer.from}. ` +
          `To take it — into ~/popbot/sent_files on ${offer.to}, where you run — call the popbot tool accept_file_transfer with transferId "${offer.id}". ` +
          'To turn it down, decline_file_transfer. The offer lapses in an hour.';
      }
      const sent = desktopMailbox().mail({ to: target.id, from: caller, senderName: sender_name ?? null, summary, body });
      dlog('mcp.popbot.sendMail', { by: caller, to: target.id, messageId: sent.id, transferId: transferId ?? null });
      return { messageId: sent.id, to: target.name, ...(transferId ? { transferId } : {}) };
    },

    async reply({ messageId, text, summary, sender_name }, caller) {
      if (!caller) return fail('only a chat has a mailbox to answer from');
      const sent = desktopMailbox().reply({ messageId, from: caller, senderName: sender_name ?? null, summary, body: text ?? null });
      dlog('mcp.popbot.reply', { by: caller, to: sent.toChatId, messageId: sent.id, replyTo: messageId });
      return { messageId: sent.id, to: getChat(sent.toChatId)?.name ?? sent.toChatId };
    },

    listMailbox(caller) {
      if (!caller) return fail('only a chat has a mailbox');
      return { messages: desktopMailbox().list(caller).map((m) => mailListing(m, (from) => relation(caller, from))) };
    },

    readMessage({ messageId }, caller) {
      if (!caller) return fail('only a chat has a mailbox');
      const m = desktopMailbox().read(caller, messageId);
      return { id: m.id, from: m.fromName, fromChat: m.fromChatId, summary: m.summary, body: m.body, replyTo: m.replyTo, at: new Date(m.createdAt).toISOString() };
    },

    deleteMessages({ messageIds }, caller) {
      if (!caller) return fail('only a chat has a mailbox');
      return desktopMailbox().delete(caller, messageIds);
    },

    async startCodeReview({ prNumber, scm }, caller) {
      const res = await getReviewByNumber(prNumber, scm === 'perforce' ? 'perforce' : 'git');
      if (!res.ok) return fail(`review #${prNumber} not found (${res.reason}${res.error ? `: ${res.error}` : ''})`);
      const pr = res.pr;
      const existing = findByPr(pr.number);
      if (existing) {
        if (!existing.closed) return { chat: summarize(existing.chat, caller, false), existing: true };
        const reopened = await reopenChatWithWorkspace(existing.chat.id);
        if (reopened.ok) {
          changed(existing.chat.id, 'reopened');
          return { chat: summarize(reopened.chat, caller, false), existing: true };
        }
      }
      const isSwarm = pr.scm === 'swarm';
      const repoId = isSwarm ? listRepos().find((r) => r.scm === 'perforce')?.id : lastRepoId();
      if (!repoId) return fail('no Perforce repository is configured for a Swarm review');
      const result = await createChatWithWorkspace({
        name: `[CR] PR #${pr.number} · ${pr.title.slice(0, 80)}`,
        pr: pr.number,
        prUrl: pr.url,
        type: 'lite',
        repoId,
        ...agentDefaults('codeReview'),
      });
      if (!result.ok) return fail(describeCreateFailure(result));
      const tmpl = (isSwarm
        ? (templates().startClReview ?? DEFAULT_START_CL_REVIEW_TEMPLATE)
        : (templates().startCodeReview ?? DEFAULT_START_CODE_REVIEW_TEMPLATE)).trim();
      if (tmpl) {
        sendInBackground(result.chat.id, isSwarm
          ? expandTemplate(tmpl, { reviewid: pr.number, reviewtitle: pr.title, reviewurl: pr.url })
          : expandTemplate(tmpl, { prnum: pr.number, prtitle: pr.title, branch: pr.headRefName, slot: '' }));
      }
      dlog('mcp.popbot.review', { by: caller, chatId: result.chat.id, pr: pr.number });
      changed(result.chat.id, 'created');
      return { chat: summarize(result.chat, caller, false), existing: false };
    },

    async openTicketChat({ ticket, repoId: wantedRepo, baseBranch: wantedBase }, caller) {
      const res = await activeTicketSource().getIssue(ticket.trim());
      if (!res.ok) return fail(`ticket ${ticket} not found (${res.reason}${res.error ? `: ${res.error}` : ''})`);
      const issue = res.issue;
      const id = issue.identifier;
      const existing = findByTicket(id);
      if (existing) {
        if (!existing.closed) return { chat: summarize(existing.chat, caller, false), existing: true };
        const reopened = await reopenChatWithWorkspace(existing.chat.id);
        if (reopened.ok) {
          changed(existing.chat.id, 'reopened');
          return { chat: summarize(reopened.chat, caller, false), existing: true };
        }
      }
      const repoId = wantedRepo?.trim() || lastRepoId();
      const repo = getRepo(repoId);
      if (!repo) return fail(`unknown repository "${repoId}"`);
      const scm = repo.scm ?? DEFAULT_SOURCE_CONTROL;
      const idSlug = id.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
      const branch = `${await branchUsername()}/${idSlug}-${slugify(issue.title)}`;
      const baseBranch = scm === 'perforce' ? 'latest' : (wantedBase?.trim() || repo.defaultBase || 'main');
      const result = await createChatWithWorkspace({
        name: `${id} · ${issue.title.slice(0, 60)}`,
        ticket: id,
        branch,
        baseBranch,
        type: 'lite',
        allocateSlot: true,
        repoId,
        ...agentDefaults('general'),
      });
      if (!result.ok) return fail(describeCreateFailure(result));
      void activeTicketSource().promoteIssue(id).catch(() => undefined);
      const tmpl = (templates().startTicket ?? DEFAULT_START_TICKET_TEMPLATE).trim();
      if (tmpl) {
        const description = issue.description ?? '';
        const scmVars = (SOURCE_CONTROL_PROVIDERS[scm] ?? SOURCE_CONTROL_PROVIDERS[DEFAULT_SOURCE_CONTROL]).promptVars;
        sendInBackground(result.chat.id, expandTemplate(tmpl, {
          ticketid: id,
          tickettitle: issue.title,
          description,
          markdown: description,
          ticketurl: issue.url ?? '',
          priority: priorityLabel(issue.priority),
          project: issue.project?.name ?? '',
          branch,
          ...scmVars,
          slot: result.chat.slotId ?? '',
        }));
      }
      dlog('mcp.popbot.ticket', { by: caller, chatId: result.chat.id, ticket: id });
      changed(result.chat.id, 'created');
      return { chat: summarize(result.chat, caller, false), existing: false };
    },

    listRefs() {
      return listChatRefs();
    },

    async transferFile({ path, toChat, message, from, sender_name }, caller) {
      const target = getChat(toChat);
      if (!target) return fail(`no chat ${toChat}`);
      if (target.id === caller) return fail('that is your own chat');
      if (target.host?.botId) return fail(`${target.name} is a bot, and bots cannot accept files yet`);
      if (target.cloud) return fail(`${target.name} runs in the cloud, which files cannot be sent to`);
      if (!isOpen(target.id)) return fail(`chat ${target.name} is closed; reopen it first`);
      // An offer is a message: from a manager to its workers only,
      // interrupting them. Anyone else attaches a file to mail.
      const rel = caller ? relation(caller, target.id) : null;
      if (rel !== 'worker') return fail(`only a manager can offer files to its workers, and ${target.name} is not yours (list_chats relationship); attach it to mail instead (send_mail attach)`);
      const sender = caller ? getChat(caller) : null;
      const offer = await offerFileTransfer(
        { from: from ?? machineOfChat(sender), fromPath: path, to: machineOfChat(target), fromChatId: caller, toChatId: target.id },
        (lapsed) => tellChat(caller, `Nobody accepted "${fileName(lapsed.fromPath)}" within an hour, so the offer to chat "${target.name}" lapsed.`, target.id, `Nobody took ${fileName(lapsed.fromPath)}; the offer lapsed.`),
      );
      followTransfer(offer.id);
      tellChat(
        target.id,
        `I'm offering you a file from ${offer.from}: "${fileName(offer.fromPath)}" (${humanSize(offer.size)}).` +
          (message?.trim() ? `\n\n${message.trim()}` : '') +
          `\n\nTo take it — into ~/popbot/sent_files on ${offer.to}, where you run — call the popbot tool accept_file_transfer with transferId "${offer.id}". ` +
          'To turn it down, decline_file_transfer. The offer lapses in an hour.',
        caller,
        `File for you: ${fileName(offer.fromPath)}`,
        { interrupt: true, senderName: sender_name ?? sender?.name },
      );
      dlog('mcp.popbot.transferFile', { by: caller, to: target.id, id: offer.id, size: offer.size });
      return transferSummary(offer);
    },

    async acceptFileTransfer({ transferId, waitSeconds }, caller) {
      await acceptFileTransfer(transferId, caller);
      const t = await getFileTransfer(transferId, waitSeconds * 1000);
      if (!t) return fail(`no transfer ${transferId}`);
      if (t.phase === 'done') arrivalSeen.add(t.id);
      return transferSummary(t);
    },

    async declineFileTransfer({ transferId, reason }, caller) {
      const t = declineFileTransfer(transferId, caller);
      tellChat(
        t.fromChatId,
        `Chat "${getChat(t.toChatId)?.name ?? t.toChatId}" declined "${fileName(t.fromPath)}"${reason?.trim() ? `: ${reason.trim()}` : '.'}`,
        t.toChatId,
        `${getChat(t.toChatId)?.name ?? 'The other chat'} declined ${fileName(t.fromPath)}.`,
      );
      return transferSummary(t);
    },

    async getFileTransfer({ transferId, waitSeconds }) {
      const t = await getFileTransfer(transferId, waitSeconds * 1000);
      return t ? transferSummary(t) : fail(`no transfer ${transferId}`);
    },

    async cancelFileTransfer({ transferId }, caller) {
      return transferSummary(cancelFileTransfer(transferId, caller));
    },

    goToMessage({ chatId, messageId }, caller) {
      const chat = getChat(chatId);
      if (!chat) return fail(`no chat ${chatId}`);
      const message = getMessage(messageId);
      if (!message || message.chatId !== chatId) return fail(`no message ${messageId} in chat ${chatId}`);
      AgentHost.emit({ type: 'go-to-message', chatId, messageId, ts: Date.now() });
      dlog('mcp.popbot.goTo', { by: caller, chatId, messageId });
      return { ok: true };
    },

    getTranscript({ chatId: wanted, from, to, includeTools, maxChars }, caller) {
      const chatId = wanted ?? caller;
      if (!chatId) return fail('pass chatId');
      if (!getChat(chatId)) return fail(`no chat ${chatId}`);
      // Only the window asked for is read, TRANSCRIPT_WINDOW rows at most
      // (more than fits in maxChars) — never the whole chat.
      const total = countMessages(chatId);
      const start = Math.max(0, from ?? 0);
      const wantedEnd = Math.min(to ?? total - 1, total - 1);
      const end = Math.min(wantedEnd, start + TRANSCRIPT_WINDOW - 1);
      const rows = end >= start ? listMessagesRange(chatId, start, end - start + 1) : [];
      const r = renderTranscript(transcriptEntries(rows, { includeTools, firstIndex: start }), { from: start, to: end, maxChars });
      const unread = !r.truncated && end < wantedEnd;
      const text = unread ? `${r.text}… (more from #${end + 1}; ask with from=${end + 1})\n` : r.text;
      return { chatId, text, count: r.count, total, truncated: r.truncated || unread };
    },

    searchTranscripts({ query, chatId: wanted, allChats, includeClosed, mode, contextChars, maxResults, caseSensitive }, caller) {
      // Scope: one chat, every open chat, or everything.
      let chatIds: string[] | undefined;
      if (!allChats && !includeClosed) {
        const id = wanted ?? caller;
        if (!id || !getChat(id)) return fail(wanted ? `no chat ${wanted}` : 'pass chatId, allChats or includeClosed');
        chatIds = [id];
      }
      const res = searchTranscripts(query, { chatIds, includeClosed, mode, contextChars, maxResults, caseSensitive });
      if (!res.ok) return fail(res.error);
      dlog('mcp.popbot.search', { by: caller, mode, scope: chatIds ? 'chat' : includeClosed ? 'all' : 'open', matches: res.hits.length });
      return { matches: res.hits };
    },


  };
}
