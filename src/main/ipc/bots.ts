/**
 * Bots (the Bots tab). A bot lives on a host — in its config, run by it
 * whether or not this app is open (src/host/bots.ts). This side finds
 * every host's bots, gives each a chat record here under the id its host
 * uses, and keeps those chats attached so their transcripts stay current
 * — as it does any host chat that ran on while this app was away.
 *
 * A bot's chat is an ordinary host chat with `host.botId` set. It is
 * not in the Chats tab: opening and closing it only shows and hides the
 * column. The bot runs until it is paused or killed.
 */
import { ipcMain } from 'electron';
import { IpcChannel, type BotHostListing, type BotResult } from '@shared/ipc';
import type { HostBotInfo, HostBotInput } from '@shared/hostProtocol';
import { RAW_CHAT_REPO_ID, type ChatRecord, type HostRecord } from '@shared/persistence';
import { AgentHost } from '../agents/AgentHost';
import { hostBotAction, killHostBot, probeHost, saveHostBot } from '../agents/hostClient';
import { closeChat, createChat, deleteChat, getChat, listClosedChats, listOpenChats, renameChat, setChatHost, updateChatAgentConfig } from '../persistence/chats';
import { getHost, listHosts } from '../persistence/hosts';
import { isDbOpen } from '../persistence/db';
import { syncHostChats, takeHostMail } from './hostChatSync';
import { forgetHost, noteHostChats } from './closedLiveness';
import { dlog } from '../diagLog';

/** How often the hosts are asked about their bots. */
const REFRESH_MS = 30_000;

/** The last answer from each host. */
const listings = new Map<string, BotHostListing>();
let refreshing: Promise<void> | null = null;

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Ask every host for its bots; make and attach their chats. */
function refresh(): Promise<void> {
  if (!refreshing) {
    refreshing = refreshNow().finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

async function refreshNow(): Promise<void> {
  if (!isDbOpen()) return;
  const hosts = listHosts();
  for (const id of [...listings.keys()]) {
    if (hosts.some((h) => h.id === id)) continue;
    listings.delete(id);
    forgetHost(id);
  }
  await Promise.all(hosts.map(async (host) => {
    try {
      const info = await probeHost(host);
      const bots = info.bots ?? [];
      listings.set(host.id, {
        hostId: host.id,
        hostName: host.name,
        reachable: true,
        accounts: info.accounts,
        botFeatures: info.botFeatures,
        bots,
        repos: info.repos.map((r) => ({ id: r.id, defaultBase: r.defaultBase })),
      });
      const active = new Set<string>();
      for (const bot of bots) {
        if (!bot.loop) {
          const chat = ensureBotChat(host, bot);
          if (chat) void follow(chat.id);
        }
        for (const run of bot.runs ?? []) {
          active.add(run.chatId);
          const chat = ensureBotChat(host, { ...bot, chatId: run.chatId, name: run.name, loopAgent: run.agent });
          if (chat && info.chats?.some(c => c.chatId === chat.id && c.alive)) void follow(chat.id);
        }
      }
      for (const chat of listOpenChats()) {
        if (chat.host?.hostId !== host.id || !chat.host.botId || !chat.id.startsWith('chat_run_') || active.has(chat.id)) continue;
        await AgentHost.dispose(chat.id);
        closeChat(chat.id);
        AgentHost.emit({ type: 'chats-changed', chatId: chat.id, reason: 'closed', ts: Date.now() });
      }
      // Closed chats whose session is still up there, for the chat list.
      noteHostChats(host.id, info.chats ?? []);
      // What the host's own tools did while this app was away: chats made,
      // closed or reopened there.
      if (info.roster) await syncHostChats(host, info.roster).catch((err: unknown) => dlog('hostsync.failed', { host: host.name, error: message(err) }));
      // And the mail its chats sent each other meanwhile.
      await takeHostMail(host).catch((err: unknown) => dlog('hostsync.mail-failed', { host: host.name, error: message(err) }));
      // An open chat on the host that went on without this app — another
      // chat there messaged it while this app was away — is followed too,
      // so its transcript here catches up without anyone opening it.
      const running = new Map((info.chats ?? []).filter((c) => c.alive).map((c) => [c.chatId, c.lastSeq]));
      for (const chat of listOpenChats()) {
        if (chat.host?.hostId !== host.id || chat.host.botId) continue;
        const seq = running.get(chat.id);
        if (seq !== undefined && seq > chat.host.lastSeq) void follow(chat.id);
      }
    } catch (err) {
      noteHostChats(host.id, null);
      const prior = listings.get(host.id);
      listings.set(host.id, {
        hostId: host.id,
        hostName: host.name,
        reachable: false,
        error: message(err).replace(new RegExp(`^${host.name}: `), ''),
        // What it last said, else the bot chats this app already has.
        bots: prior?.bots ?? botsFromChats(host.id),
        repos: prior?.repos ?? [],
      });
    }
  }));
}

/** Keep the bot's chat on its stream, so its transcript here is current
 *  whether or not its column is showing. */
async function follow(chatId: string): Promise<void> {
  if (AgentHost.isAttached(chatId)) return;
  try {
    await AgentHost.attachHostChat(chatId);
  } catch (err) {
    dlog('bots.follow-failed', { chatId, error: message(err) });
    await AgentHost.dispose(chatId).catch(() => undefined);
  }
}

/** The bot's chat record here, made on first sight. It starts closed:
 *  a bot shows in the Bots tab, and its column only when opened. */
function ensureBotChat(host: HostRecord, bot: HostBotInfo): ChatRecord | null {
  const existing = getChat(bot.chatId);
  if (existing) {
    if (existing.host?.hostId !== host.id) {
      // The same bot id on two hosts: one chat id. First one wins.
      dlog('bots.chat-id-taken', { chatId: bot.chatId, host: host.name, holder: existing.host?.hostName ?? 'local' });
      return null;
    }
    if (existing.agent !== (bot.loopAgent ?? 'claude')) updateChatAgentConfig(existing.id, { agent: bot.loopAgent ?? 'claude' });
    if (existing.name !== bot.name) renameChat(existing.id, bot.name);
    // Its picture rides on the chat, for the column and thumbnail.
    if (existing.host && (existing.host.botAvatar ?? null) !== (bot.avatar ?? null)) {
      setChatHost(existing.id, { ...existing.host, botAvatar: bot.avatar ?? null });
      const fresh = getChat(existing.id);
      if (fresh) AgentHost.emit({ type: 'chat-updated', chatId: fresh.id, chat: fresh, ts: Date.now() });
      return fresh;
    }
    return existing;
  }
  const chat = createChat({
    id: bot.chatId,
    name: bot.name,
    repoId: RAW_CHAT_REPO_ID,
    agent: bot.loopAgent ?? 'claude',
    host: {
      hostId: host.id,
      hostName: host.name,
      repoId: null,
      kind: 'scratch',
      branch: null,
      baseBranch: null,
      slotId: null,
      slotPrefix: null,
      cwd: null,
      lastSeq: 0,
      botId: bot.id,
      botAvatar: bot.avatar ?? null,
    },
  });
  closeChat(chat.id);
  dlog('bots.chat-made', { chatId: chat.id, host: host.name, bot: bot.id });
  return getChat(chat.id);
}

/** A host that is off still shows its bots, from their chats here. */
function botsFromChats(hostId: string): HostBotInfo[] {
  return [...listOpenChats(), ...listClosedChats(1000)]
    .filter((c) => c.host?.hostId === hostId && c.host.botId && !c.id.startsWith('chat_run_'))
    .map((c) => ({
      id: c.host!.botId!,
      name: c.name,
      prompt: '',
      repoId: null,
      triggers: [],
      peers: [],
      githubLogin: null,
      gitName: null,
      email: null,
      avatar: null,
      claudeModel: null,
      claudeReasoningEffort: null,
      enabled: true,
      chatId: c.id,
      hasToken: false,
      state: 'idle' as const,
      lastPollAt: null,
      lastError: null,
      watching: [],
    }));
}

/** Every host's bots, for the popbot tools. `fresh` asks the hosts again. */
export async function botListings(fresh: boolean): Promise<BotHostListing[]> {
  if (fresh || listings.size === 0) await refresh();
  return [...listings.values()];
}

/** The bot's chat record here, made if missing — for the popbot tools'
 *  message_bot, which reaches a bot through its chat. */
export function botChat(hostId: string, bot: HostBotInfo): ChatRecord | null {
  const host = getHost(hostId);
  if (!host) return null;
  const chat = ensureBotChat(host, bot);
  if (chat) void follow(chat.id);
  return chat;
}

function hostOr(hostId: string): HostRecord {
  const host = typeof hostId === 'string' ? getHost(hostId) : null;
  if (!host) throw new Error('that host is no longer in Preferences ▸ Hosts');
  return host;
}

async function guarded<T extends object>(fn: () => Promise<T>): Promise<BotResult<T>> {
  try {
    return { ok: true, ...(await fn()) };
  } catch (err) {
    return { ok: false, error: message(err) };
  }
}

export function registerBotsHandlers(): void {
  ipcMain.handle(IpcChannel.BotsList, async (_e, fresh: boolean) => {
    if (fresh || listings.size === 0) await refresh();
    return [...listings.values()];
  });

  ipcMain.handle(IpcChannel.BotsSave, (_e, hostId: string, botId: string | null, input: HostBotInput) =>
    guarded(async () => {
      const host = hostOr(hostId);
      if (!input || typeof input !== 'object' || typeof input.name !== 'string') throw new Error('a bot needs a name');
      // Old daemons echo unknown fields and silently discard unknown triggers.
      // Check the live daemon before sending any newly supported credentials.
      const secrets = ['slackAppToken', 'slackBotToken', 'linearKey'].some(key => key in input);
      const notion = 'notionToken' in input;
      const discord = 'discordBotToken' in input || 'discordAccessToken' in input;
      const custom = 'otherSecrets' in input;
      if (secrets || notion || discord || custom || input.loop || input.loopAgent === 'codex' || input.triggers?.some(t => t.kind === 'slack' || t.kind === 'linear')) {
        const info = await probeHost(host);
        if (custom && !info.botFeatures?.otherSecrets) throw new Error(`Update popbot-host on ${host.name} before saving other secrets.`);
        if (discord && !info.botFeatures?.discordTokens) throw new Error(`Update popbot-host on ${host.name} before saving Discord credentials.`);
        if (notion && !info.botFeatures?.notionToken) throw new Error(`Update popbot-host on ${host.name} before saving a Notion token.`);
        if (secrets && !info.botFeatures?.integrationTokens) throw new Error(`Update popbot-host on ${host.name} before saving Slack or Linear credentials.`);
        if (!(info.botFeatures?.loops ?? !!info.accounts)) throw new Error(`Update popbot-host on ${host.name} to save loops, Slack or Linear triggers.`);
      }
      // Keep older hosts in sync when the bot is renamed or activated from the list.
      if (input.triggers?.some(t => t.kind === 'slack')) {
        input = { ...input, triggers: input.triggers.map(t =>
          t.kind === 'slack' ? { ...t, botName: input.name.trim().replace(/^@/, '') } : t) };
      }
      const bot = await saveHostBot(host, typeof botId === 'string' ? botId : null, input).catch(err => {
        if (/Enter the Slack bot name, channel IDs and trusted user IDs before enabling Slack/i.test(message(err))) {
          throw new Error(`Update popbot-host on ${host.name} to enable Slack without channel or user restrictions.`);
        }
        throw err;
      });
      dlog('bots.saved', { host: host.name, bot: bot.id, created: !botId });
      await refresh();
      return { bot };
    }));

  // Kill: gone from its host — session, checkout, state — and its chat
  // here with it; nothing else would ever show that chat again.
  ipcMain.handle(IpcChannel.BotsKill, (_e, hostId: string, botId: string) =>
    guarded(async () => {
      const host = hostOr(hostId);
      const chatId = listings.get(hostId)?.bots.find((b) => b.id === botId)?.chatId;
      await killHostBot(host, botId);
      if (chatId && getChat(chatId)) {
        await AgentHost.dispose(chatId);
        deleteChat(chatId);
        AgentHost.emit({ type: 'chats-changed', chatId, reason: 'closed', ts: Date.now() });
      }
      dlog('bots.killed', { host: host.name, bot: botId });
      await refresh();
      return {};
    }));

  ipcMain.handle(IpcChannel.BotsAction, (_e, hostId: string, botId: string, action: 'wake' | 'pause' | 'resume' | 'reset') =>
    guarded(async () => {
      if (!['wake', 'pause', 'resume', 'reset'].includes(action)) throw new Error(`no action "${String(action)}"`);
      await hostBotAction(hostOr(hostId), botId, action);
      await refresh();
      return {};
    }));

  ipcMain.handle(IpcChannel.BotsOpen, (_e, hostId: string, botId: string, runId?: string) =>
    guarded(async () => {
      const host = hostOr(hostId);
      let bot = listings.get(hostId)?.bots.find((b) => b.id === botId);
      if (!bot) {
        await refresh();
        bot = listings.get(hostId)?.bots.find((b) => b.id === botId);
      }
      if (!bot) throw new Error(`no bot "${botId}" on ${host.name}`);
      const run = bot.runs?.find(r => r.chatId === runId);
      if (runId && !run) throw new Error('This loop chat has closed');
      const chat = ensureBotChat(host, run ? { ...bot, chatId: run.chatId, name: run.name, loopAgent: run.agent } : bot);
      if (!chat) throw new Error(`another host already has a bot with the id "${botId}"`);
      void follow(chat.id);
      // The renderer reopens it the way it reopens any chat.
      return { chat };
    }));

  setTimeout(() => void refresh(), 5_000).unref?.();
  setInterval(() => void refresh(), REFRESH_MS).unref?.();
}
