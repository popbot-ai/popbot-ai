import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { botChatId, type SlackTrigger } from '@shared/hostProtocol';
import type { SpawnOpts } from '../main/agents/types';
import { HostBots } from './bots';
import { defaultConfig } from './config';
import { HostSessions } from './sessions';
import type { HostWorkspaces } from './workspaces';
import { slackManifest } from '@shared/slackManifest';
import { finalAnswer } from './loopRuns';
import { accepts, type SlackMessage, tickets, comment, replyInThread } from './loopIntegrations';
import { takeHostAccounts } from './hostAccounts';

const agents = new Map<string, SpawnOpts>();
const prompts = new Map<string, string[]>();
let incoming: (profile: string, event: SlackMessage) => void;
vi.mock('../main/agents/ClaudeBackend', () => ({
  ClaudeBackend: { spawn(opts: SpawnOpts) {
    agents.set(opts.chatId, opts);
    return {
      isAlive: () => true, dispose: async () => undefined,
      sendUser: async (text: string) => prompts.set(opts.chatId, [...prompts.get(opts.chatId) ?? [], text]),
    };
  } },
}));
vi.mock('./loopIntegrations', async original => ({
  ...await original<typeof import('./loopIntegrations')>(),
  SlackSockets: class {
    sync(_profiles: unknown, callback: typeof incoming) { incoming = callback; }
    stop() {}
    isConnected() { return true; }
  },
  tickets: vi.fn(), comment: vi.fn(), replyInThread: vi.fn(),
}));

const slack: SlackTrigger = { id: 's', kind: 'slack', botName: 'Scout', enabled: true, profile: 'WORK',
  channels: ['C'], users: ['U'], prompt: 'Answer concisely', reply: true };
const mention = { type: 'app_mention', channel: 'C', user: 'U', text: 'Hello', ts: '1' };
function end(chatId: string, ...parts: string[]): void {
  const send = agents.get(chatId)!.onEvent;
  for (const delta of parts) send({ type: 'text-delta', ts: Date.now(), chatId, messageId: 'm', delta });
  send({ type: 'session-status', chatId, status: 'idle', ts: Date.now() });
}
let bots: HostBots;
function host(dir = mkdtempSync(join(tmpdir(), 'popbot-loop-'))) {
  const config = { ...defaultConfig(), workspacesDir: dir };
  const sessions = new HostSessions(config, { claude: null, codex: null }, {} as HostWorkspaces);
  bots = new HostBots(config, join(dir, 'config.json'), sessions);
  sessions.useBots(bots);
  return { sessions, config, runs: () => bots.list()[0].runs! };
}
afterEach(() => {
  bots?.stop(); agents.clear(); prompts.clear(); vi.clearAllMocks();
});

describe('trigger chats', () => {
  it('keeps the scheduler separate, numbers simultaneous chats, closes only idle or completed runs', async () => {
    const { runs, sessions, config } = host();
    bots.save(null, { name: 'Scout', loop: true, prompt: 'Check builds', idleMinutes: 2,
      triggers: ['first', 'second', 'third'].map(message => ({ kind: 'cron', schedule: '0 9 * * *', id: message, message })) });
    expect(agents.size).toBe(0);
    const nine = new Date(2026, 8, 8, 9);
    bots['runCron'](nine);
    bots['runCron'](nine);
    await vi.waitFor(() => expect(prompts.size).toBe(3));
    expect(runs().map(r => r.name)).toEqual(['Scout #1', 'Scout #2', 'Scout #3']);
    const [a, b, c] = runs().map(r => r.chatId);
    expect(agents.get(a)?.cwd).not.toBe(agents.get(b)?.cwd);
    expect(agents.get(a)?.appendSystemPrompt).toContain('Check builds');
    expect(prompts.get(a)?.[0]).toContain('first');
    end(a, 'Done\n*****TASK', ' COMPLETE*****');
    end(b, 'Still waiting');
    await vi.waitFor(() => expect(runs()).toHaveLength(2));
    expect(sessions.get(a)).toBeUndefined();
    const later = new Date(Date.now() + 180000);
    later.setMinutes(30 + (later.getMinutes() % 30));
    bots['runCron'](later);
    await vi.waitFor(() => expect(runs().map(r => r.chatId)).toEqual([c]));
    bots.stop();
    bots = new HostBots(config, join(config.workspacesDir, 'config.json'), sessions);
    sessions.useBots(bots);
    bots['runCron'](new Date(2026, 8, 9, 9));
    await vi.waitFor(() => expect(runs()[1]?.name).toBe('Scout #4'));
  });

  it('allows all channels and users independently and posts back to the originating thread', async () => {
    const { runs } = host();
    const bot = bots.save(null, { name: 'Scout', loop: true, triggers: [slack] });
    const saved = bots.save(bot.id, { name: 'Renamed', triggers: [{ ...slack, botName: '', channels: [' ', ''], users: [] }] });
    const open = saved.triggers[0];
    if (open.kind !== 'slack') throw new Error('Expected Slack trigger');
    expect(open.channels).toEqual([]);
    expect(open.users).toEqual([]);
    expect(open.enabled).toBe(true);
    expect(open.botName).toBe('Renamed');
    expect(bots.save(bot.id, { name: 'Scout' }).triggers[0]).toMatchObject({ botName: 'Scout' });
    const event = { ...mention, channel: 'C2', user: 'U2' };
    expect(accepts({ ...slack, channels: [] }, event)).toBe(false);
    expect(accepts({ ...slack, users: [] }, event)).toBe(false);
    expect(accepts({ ...slack, channels: [] }, { ...event, user: 'U' })).toBe(true);
    expect(accepts({ ...slack, users: [] }, { ...event, channel: 'C' })).toBe(true);
    expect(accepts(open, { ...event, bot_id: 'B' })).toBe(false);
    expect(accepts(open, { ...event, user: '' })).toBe(false);
    incoming('WORK', event);
    await vi.waitFor(() => expect(prompts.size).toBe(1));
    const id = runs()[0].chatId;
    incoming('WORK', { ...event, type: 'message', thread_ts: '1', ts: '2', user: 'U3' });
    await bots['runtime'](bot.id).chain;
    end(id, 'Reply');
    await vi.waitFor(() => expect(prompts.get(id)).toHaveLength(2));
    expect(replyInThread).toHaveBeenCalledWith('WORK', 'C2', '1', 'Reply');
  });

  it('requests direct message events and a writable Slack Messages tab', () => {
    const manifest = JSON.parse(slackManifest('Scout'));
    expect(manifest.settings.event_subscriptions.bot_events).toContain('message.im');
    expect(manifest.oauth_config.scopes.bot).toContain('im:history');
    expect(manifest.features.app_home).toMatchObject({ messages_tab_enabled: true, messages_tab_read_only_enabled: false });
  });

  it('starts a task for a human DM, deduplicates it and routes its thread back to the same chat', async () => {
    const { runs } = host();
    const bot = bots.save(null, { name: 'Scout', loop: true, triggers: [{ ...slack, channels: [], users: [] }] });
    const dm = { ...mention, type: 'message', channel_type: 'im', channel: 'D1' };
    expect(accepts(slack, dm)).toBe(false);
    expect(accepts({ ...slack, channels: [] }, { ...dm, user: 'other' })).toBe(false);
    for (const channel_type of ['channel', 'group', 'mpim']) incoming('WORK', { ...dm, channel_type, ts: channel_type });
    incoming('WORK', { ...dm, bot_id: 'B', ts: 'bot' });
    incoming('WORK', { ...dm, subtype: 'message_changed', ts: 'edit' });
    incoming('WORK', { ...dm, thread_ts: 'unknown', ts: 'orphan' });
    incoming('WORK', dm);
    incoming('WORK', dm);
    await bots['runtime'](bot.id).chain;
    expect(runs()).toHaveLength(1);
    const id = runs()[0].chatId;
    expect(prompts.get(id)).toHaveLength(1);
    incoming('WORK', { ...dm, thread_ts: '1', ts: '2', text: 'More info' });
    await bots['runtime'](bot.id).chain;
    end(id, 'Hello back');
    await vi.waitFor(() => expect(prompts.get(id)).toHaveLength(2));
    expect(prompts.get(id)?.[1]).toContain('More info');
    expect(replyInThread).toHaveBeenCalledWith('WORK', 'D1', '1', 'Hello back');
    incoming('WORK', { ...dm, ts: '3' });
    await bots['runtime'](bot.id).chain;
    expect(runs()).toHaveLength(2);
  });

  it.each([true, false])('routes Slack mentions and queued replies with loop=%s', async loop => {
    const { runs } = host();
    const bot = bots.save(null, { name: 'Scout', loop, triggers: [slack] });
    incoming('WORK', { ...mention, user: 'other' });
    incoming('WORK', { ...mention, bot_id: 'bot' });
    incoming('WORK', { ...mention, channel: 'elsewhere' });
    incoming('WORK', { ...mention, type: 'message', thread_ts: 'unknown' });
    incoming('WORK', mention);
    incoming('WORK', mention);
    await vi.waitFor(() => expect(prompts.size).toBe(1));
    const id = loop ? runs()[0].chatId : botChatId(bot.id);
    expect(prompts.get(id)).toHaveLength(1);
    incoming('WORK', { ...mention, type: 'message', thread_ts: '1', ts: '2', text: 'Follow up' });
    await bots['runtime'](bot.id).chain;
    end(id, 'What do you need?');
    await vi.waitFor(() => expect(prompts.get(id)).toHaveLength(2));
    expect(prompts.get(id)?.[1]).toContain('Follow up');
    end(id, 'Finished\n*****TASK COMPLETE*****');
    await vi.waitFor(() => expect(replyInThread).toHaveBeenLastCalledWith('WORK', 'C', '1', 'Finished'));
    expect(runs()).toHaveLength(0);
    bots.setEnabled(bot.id, false);
    incoming('WORK', { ...mention, ts: '3' });
    await bots['runtime'](bot.id).chain;
    expect(prompts.size).toBe(1);
  });

  it('deduplicates Linear tickets and comments once on completion', async () => {
    const { runs } = host();
    vi.mocked(tickets).mockResolvedValue([{ id: 'issue', identifier: 'ENG-2', url: 'url', title: 'Bug', description: null, state: { name: 'Todo' } }]);
    const bot = bots.save(null, { name: 'Scout', loop: true, triggers: [
      { id: 'a', kind: 'linear', profile: 'WORK', team: 'ENG', label: 'bot', pollSeconds: 60, reply: true, prompt: 'Triage' },
    ] });
    await vi.waitFor(() => expect(runs()).toHaveLength(1));
    bots.wake(bot.id);
    await vi.waitFor(() => expect(tickets).toHaveBeenCalledTimes(2));
    expect(runs()).toHaveLength(1);
    const id = runs()[0].chatId;
    expect(agents.get(id)?.appendSystemPrompt).toContain('Triage');
    end(id, 'Fixed\n*****TASK COMPLETE*****');
    await vi.waitFor(() => expect(comment).toHaveBeenCalledWith('WORK', 'issue', 'Fixed'));
  });

  it('ignores quoted and nonterminal completion markers', () => {
    expect(finalAnswer('Example: *****TASK COMPLETE*****').complete).toBe(false);
    expect(finalAnswer('*****TASK COMPLETE*****\nstill working').complete).toBe(false);
  });

  it.each([
    ['notionToken', 'hasNotionToken', 'NOTION_TOKEN'],
    ['discordBotToken', 'hasDiscordBotToken', 'DISCORD_BOT_TOKEN'],
    ['discordAccessToken', 'hasDiscordAccessToken', 'DISCORD_ACCESS_TOKEN'],
  ] as const)('passes %s only to its bot and hides it from the desktop', async (key, flag, variable) => {
    const { runs } = host();
    const saved = bots.save(null, { name: 'Scout', loop: true, [key]: ' test-private ',
      triggers: [{ kind: 'cron', schedule: '0 9 * * *', id: 'check', message: 'Check notes' }] });
    expect(saved[flag]).toBe(true);
    expect(saved).not.toHaveProperty(key);
    bots.save(saved.id, { name: 'Scout renamed' });
    expect(JSON.stringify(bots.list())).not.toContain('test-private');
    bots['runCron'](new Date(2026, 8, 8, 9));
    await vi.waitFor(() => expect(prompts.size).toBe(1));
    expect(agents.get(runs()[0].chatId)?.env?.[variable]).toBe('test-private');
    const other = bots.save(null, { name: 'Helper', enabled: false });
    expect(bots.spawnFor(botChatId(other.id))?.env).not.toHaveProperty(variable);
    expect(bots.spawnFor(botChatId(saved.id))?.env[variable]).toBe('test-private');
    expect(bots.save(saved.id, { name: 'Scout', [key]: null })[flag]).toBe(false);
    expect(bots.spawnFor(botChatId(saved.id))?.env).not.toHaveProperty(variable);
  });

  it('uses per-bot Slack and Linear credentials without exposing them in bot listings', async () => {
    const { config } = host();
    const { integrationProfile, loopSecret } = await import('./loopIntegrations');
    const trigger = { ...slack, profile: 'DEFAULT', enabled: false };
    const linear = { id: 'l', kind: 'linear' as const, profile: 'DEFAULT', team: 'ENG', label: 'bot', pollSeconds: 60, reply: false, prompt: '' };
    const saved = bots.save(null, { name: 'Scout', loop: true, enabled: false, triggers: [trigger, linear],
      slackAppToken: 'xapp-private', slackBotToken: 'xoxb-private', linearKey: 'lin-private' });
    expect(saved).toMatchObject({ hasSlackAppToken: true, hasSlackBotToken: true, hasLinearKey: true });
    bots.save(saved.id, { name: 'Scout renamed' });
    expect(JSON.stringify(bots.list())).not.toContain('private');
    const bot = config.bots[0];
    expect(loopSecret(integrationProfile(bot, trigger), 'SLACK_APP_TOKEN')).toBe('xapp-private');
    expect(loopSecret(integrationProfile(bot, trigger), 'SLACK_BOT_TOKEN')).toBe('xoxb-private');
    expect(loopSecret(integrationProfile(bot, linear), 'LINEAR_KEY')).toBe('lin-private');
    expect(bots.save(saved.id, { name: 'Scout', slackBotToken: null }).hasSlackBotToken).toBe(false);
  });

  it('removes machine-specific secrets from inherited environment variables', () => {
    const env = { POPBOT_CLAUDE_ACCOUNT_WORK: 'test', POPBOT_CODEX_ACCOUNT_WORK: '{"accessToken":"test","chatgptAccountId":"w"}' };
    expect(takeHostAccounts(env).codex[0].id).toBe('host:WORK');
    expect(env).toEqual({});
  });
});
