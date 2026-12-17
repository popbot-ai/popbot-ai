import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { botChatId, type SlackTrigger } from '@shared/hostProtocol';
import type { PickedAttachment } from '@shared/ipc';
import type { SpawnOpts } from '../main/agents/types';
import { HostBots } from './bots';
import { defaultConfig, loadConfig } from './config';
import { parseBotSecrets } from '@shared/botSecrets';
import { HostSessions } from './sessions';
import type { HostWorkspaces } from './workspaces';
import { slackManifest } from '@shared/slackManifest';
import { finalAnswer } from './loopRuns';
import { accepts, type SlackMessage, tickets, comment, replyInThread } from './loopIntegrations';
import { takeHostAccounts } from './hostAccounts';

const attachments = new Map<string, PickedAttachment[][]>();
const agents = new Map<string, SpawnOpts>();
const prompts = new Map<string, string[]>();
let incoming: (profile: string, event: SlackMessage) => void;
vi.mock('../main/agents/ClaudeBackend', () => ({
  ClaudeBackend: { spawn(opts: SpawnOpts) {
    agents.set(opts.chatId, opts);
    return {
      isAlive: () => true, dispose: async () => undefined,
      sendUser: async (text: string, files: PickedAttachment[] = []) => {
        prompts.set(opts.chatId, [...prompts.get(opts.chatId) ?? [], text]);
        attachments.set(opts.chatId, [...attachments.get(opts.chatId) ?? [], files]);
      },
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
  bots?.stop(); attachments.clear(); vi.unstubAllGlobals(); agents.clear(); prompts.clear(); vi.clearAllMocks();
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
    expect(prompts.get(id)).toHaveLength(2);
    expect(prompts.get(id)?.[0]).toContain('Sender Slack user ID: U2');
    expect(prompts.get(id)?.[1]).toContain('Sender Slack user ID: U3');
    expect(prompts.get(id)?.[1]).toContain('Original requester Slack user ID: U2');
    end(id, 'Reply');
    await bots['runtime'](bot.id).chain;
    expect(replyInThread).toHaveBeenCalledWith('WORK', 'C2', '1', 'Reply');
  });

  it('requests direct message events and a writable Slack Messages tab', () => {
    const manifest = JSON.parse(slackManifest('Scout'));
    expect(manifest.settings.event_subscriptions.bot_events).toContain('message.im');
    expect(manifest.oauth_config.scopes.bot).toEqual(expect.arrayContaining(['im:history', 'files:read']));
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
    incoming('WORK', dm);
    incoming('WORK', dm);
    await bots['runtime'](bot.id).chain;
    expect(runs()).toHaveLength(1);
    const id = runs()[0].chatId;
    expect(prompts.get(id)).toHaveLength(1);
    incoming('WORK', { ...dm, thread_ts: '1', ts: '2', text: 'More info' });
    await bots['runtime'](bot.id).chain;
    expect(prompts.get(id)).toHaveLength(2);
    end(id, 'Hello back');
    await bots['runtime'](bot.id).chain;
    expect(prompts.get(id)?.[1]).toContain('More info');
    expect(replyInThread).toHaveBeenCalledWith('WORK', 'D1', '1', 'Hello back');
    incoming('WORK', { ...dm, ts: '3' });
    await bots['runtime'](bot.id).chain;
    expect(runs()).toHaveLength(2);
  });

  it('keeps Slack active for hours and remembers joined channels by thread across an idle close and restart', async () => {
    const { config, sessions, runs } = host();
    const bot = bots.save(null, { name: 'Scout', loop: true, triggers: [{ ...slack, users: [] }] });
    expect(bot.idleMinutes).toBe(240);
    incoming('WORK', mention);
    await bots['runtime'](bot.id).chain;
    const first = runs()[0].chatId;
    end(first, 'Done');
    await bots['runtime'](bot.id).chain;
    bots['runCron'](new Date(Date.now() + 3 * 3600000));
    await bots['runtime'](bot.id).chain;
    expect(runs()[0].chatId).toBe(first);
    bots['runCron'](new Date(Date.now() + 5 * 3600000));
    await bots['runtime'](bot.id).chain;
    expect(runs()).toHaveLength(0);
    bots.stop();
    bots = new HostBots(config, join(config.workspacesDir, 'config.json'), sessions);
    sessions.useBots(bots);
    bots.start();
    const reply = { ...mention, type: 'message', thread_ts: '1', ts: '2', user: 'U2' };
    incoming('WORK', { ...reply, thread_ts: 'unrelated', ts: '3' });
    incoming('WORK', reply);
    await bots['runtime'](bot.id).chain;
    expect(runs()).toHaveLength(1);
    expect(runs()[0].chatId).not.toBe(first);
    expect(prompts.get(runs()[0].chatId)?.[0]).toContain('Original requester Slack user ID: U');
  });

  it('bounds Slack text and attaches images on the first message and busy image-only replies', async () => {
    const { runs, config } = host();
    const bot = bots.save(null, { name: 'Scout', loop: true, slackBotToken: 'xoxb-fake',
      triggers: [{ ...slack, profile: 'DEFAULT' }] });
    const { integrationProfile } = await import('./loopIntegrations');
    const profile = integrationProfile(config.bots[0], { ...slack, profile: 'DEFAULT' });
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    const fetchImage = vi.fn(async () => new Response(png));
    vi.stubGlobal('fetch', fetchImage);
    const file = { mimetype: 'image/png', url_private: 'https://files.slack.com/files-pri/fixture.png' };
    const files = [file, { ...file, url_private: 'https://example.org/image' }, { ...file, size: 9000000 }];
    incoming(profile, { ...mention, files, user: 'unauthorized', ts: '0' });
    incoming(profile, { ...mention, files, text: 'a'.repeat(15000) + 'OMITTED' });
    await bots['runtime'](bot.id).chain;
    const id = runs()[0].chatId;
    expect(prompts.get(id)?.[0]).toContain('[Slack message truncated]');
    expect(prompts.get(id)?.[0]).not.toContain('OMITTED');
    expect(prompts.get(id)?.[0]).not.toContain(file.url_private);
    expect(prompts.get(id)?.[0]).toContain('[Skipped 2');
    const follow = { ...mention, type: 'message', subtype: 'file_share', thread_ts: '1', ts: '2', text: '', files: [file] };
    incoming(profile, follow);
    incoming(profile, follow);
    await bots['runtime'](bot.id).chain;
    expect(fetchImage).toHaveBeenCalledTimes(2);
    expect(fetchImage).toHaveBeenCalledWith(new URL(file.url_private), expect.objectContaining({
      headers: { Authorization: 'Bearer xoxb-fake' }, redirect: 'error',
    }));
    expect(attachments.get(id)).toHaveLength(2);
    for (const turn of attachments.get(id)!) {
      expect(turn).toHaveLength(1);
      expect(turn[0].isImage).toBe(true);
      expect(readFileSync(turn[0].path)).toEqual(png);
    }
    expect(JSON.stringify(bots['runtime'](bot.id).state)).not.toContain('iVBOR');
    end(id, 'Thanks');
    await bots['runtime'](bot.id).chain;
    fetchImage.mockResolvedValueOnce(new Response('denied', { status: 403 }));
    incoming(profile, { ...follow, ts: '3', text: 'Still readable' });
    await bots['runtime'](bot.id).chain;
    expect(attachments.get(id)?.[2]).toEqual([]);
    expect(prompts.get(id)?.[2]).toContain('Still readable');
    expect(prompts.get(id)?.[2]).toContain('[Skipped 1');
  });

  it('starts from an IM thread with an unseen root and reopens it after inactivity', async () => {
    const { runs } = host();
    const bot = bots.save(null, { name: 'Scout', loop: true, idleMinutes: 1, triggers: [{ ...slack, channels: [] }] });
    const dm = { ...mention, type: 'message', channel: 'D123', thread_ts: '0.1', team: 'T1' };
    incoming('WORK', { ...dm, user: 'denied', ts: '0.2' });
    incoming('WORK', dm);
    await bots['runtime'](bot.id).chain;
    const id = runs()[0].chatId;
    expect(prompts.get(id)).toHaveLength(1);
    expect(prompts.get(id)?.[0]).toContain('Workspace ID: T1');
    expect(prompts.get(id)?.[0]).toContain('Channel ID: D123 · thread_ts: 0.1 · message ts: 1');
    end(id, 'Done\n*****TASK COMPLETE*****');
    await bots['runtime'](bot.id).chain;
    expect(replyInThread).toHaveBeenCalledWith('WORK', 'D123', '0.1', 'Done');
    expect(runs()).toHaveLength(1);
    bots['runCron'](new Date(Date.now() + 65000));
    await bots['runtime'](bot.id).chain;
    expect(runs()).toHaveLength(0);
    incoming('WORK', { ...dm, channel_type: 'im', ts: '2' });
    await bots['runtime'](bot.id).chain;
    expect(runs()).toHaveLength(1);
    expect(runs()[0].chatId).not.toBe(id);
  });

  it.each([true, false])('steers Slack replies and keeps the thread after completion with loop=%s', async loop => {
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
    const follow = { ...mention, type: 'message', thread_ts: '1', ts: '2', text: 'Follow up' };
    incoming('WORK', follow);
    incoming('WORK', follow);
    incoming('WORK', { ...follow, ts: '2.1', text: 'Another detail' });
    await bots['runtime'](bot.id).chain;
    expect(prompts.get(id)).toHaveLength(3);
    expect(prompts.get(id)?.[1]).toContain('Follow up');
    expect(prompts.get(id)?.[2]).toContain('Another detail');
    end(id, 'Finished\n*****TASK COMPLETE*****');
    incoming('WORK', { ...follow, ts: '2.2', text: 'Still here' });
    await bots['runtime'](bot.id).chain;
    expect(replyInThread).toHaveBeenLastCalledWith('WORK', 'C', '1', 'Finished');
    expect(prompts.get(id)).toHaveLength(4);
    expect(prompts.get(id)?.[3]).toContain('Still here');
    end(id, 'All done\n*****TASK COMPLETE*****');
    await bots['runtime'](bot.id).chain;
    expect(bots['runtime'](bot.id).state.runs).toHaveLength(1);
    bots.setEnabled(bot.id, false);
    incoming('WORK', { ...mention, ts: '3' });
    await bots['runtime'](bot.id).chain;
    expect(prompts.size).toBe(1);
  });

  it('keeps simultaneous threads separate when a persistent chat is busy', async () => {
    host();
    const bot = bots.save(null, { name: 'Scout', loop: false, triggers: [slack] });
    const id = botChatId(bot.id);
    incoming('WORK', mention);
    incoming('WORK', { ...mention, ts: '2', text: 'Separate request' });
    incoming('WORK', { ...mention, type: 'message', ts: '3', thread_ts: '2', text: 'More on two' });
    incoming('WORK', { ...mention, type: 'message', ts: '4', thread_ts: '1', text: 'More on one' });
    await bots['runtime'](bot.id).chain;
    expect(prompts.get(id)).toHaveLength(2);
    expect(prompts.get(id)?.[1]).toContain('More on one');
    end(id, 'Answer one');
    await bots['runtime'](bot.id).chain;
    expect(prompts.get(id)?.[2]).toContain('Separate request');
    expect(prompts.get(id)?.[2]).toContain('More on two');
    end(id, 'Answer two');
    await bots['runtime'](bot.id).chain;
    expect(vi.mocked(replyInThread).mock.calls).toEqual([
      ['WORK', 'C', '1', 'Answer one'], ['WORK', 'C', '2', 'Answer two'],
    ]);
  });

  it('routes a deferred steer to Slack and keeps later desktop turns private', async () => {
    const { runs, sessions } = host();
    const bot = bots.save(null, { name: 'Scout', loop: true, triggers: [slack] });
    incoming('WORK', { ...mention, thread_ts: 'root' });
    incoming('WORK', { ...mention, type: 'message', ts: '2', thread_ts: 'root', text: 'Update' });
    await bots['runtime'](bot.id).chain;
    const id = runs()[0].chatId;
    const start = () => agents.get(id)!.onEvent({ type: 'turn-start', chatId: id, ts: Date.now() });
    end(id, 'Initial answer');
    await bots['runtime'](bot.id).chain;
    start();
    end(id, 'Updated answer');
    await bots['runtime'](bot.id).chain;
    await sessions.send(id, { text: 'Private desktop question' });
    start();
    end(id, 'Private answer');
    await bots['runtime'](bot.id).chain;
    expect(vi.mocked(replyInThread).mock.calls).toEqual([
      ['WORK', 'C', 'root', 'Initial answer'], ['WORK', 'C', 'root', 'Updated answer'],
    ]);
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
    ['linearKey', 'hasLinearKey', 'LINEAR_API_KEY'],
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

  it('persists custom secrets per bot and returns only names to the desktop', async () => {
    const { config, runs } = host();
    const saved = bots.save(null, {
      name: 'Scout', loop: true, otherSecrets: parseBotSecrets('Z_KEY=private==\r\n\r\nA_KEY= private value '),
      triggers: [{ kind: 'cron', schedule: '0 9 * * *', id: 'check', message: 'Check' }],
    });
    expect(saved.otherSecretNames).toEqual(['A_KEY', 'Z_KEY']);
    expect(saved).not.toHaveProperty('otherSecrets');
    bots.save(saved.id, { name: 'Scout renamed' });
    bots['runCron'](new Date(2026, 8, 8, 9));
    await vi.waitFor(() => expect(prompts.size).toBe(1));
    const agent = agents.get(runs()[0].chatId);
    expect(agent?.env).toMatchObject({ Z_KEY: 'private==', A_KEY: ' private value ' });
    expect(agent?.appendSystemPrompt).not.toContain('private');
    const other = bots.save(null, { name: 'Helper', enabled: false });
    expect(bots.spawnFor(botChatId(other.id))?.env).not.toHaveProperty('Z_KEY');
    bots.save(saved.id, { name: 'Scout', otherSecrets: { A_KEY: 'private-new' } });
    expect(bots.spawnFor(botChatId(saved.id))?.env).toMatchObject({ A_KEY: 'private-new', Z_KEY: 'private==' });
    const cleared = bots.save(saved.id, { name: 'Scout', otherSecrets: { Z_KEY: null } });
    expect(cleared.otherSecretNames).toEqual(['A_KEY']);
    expect(bots.spawnFor(botChatId(saved.id))?.env).not.toHaveProperty('Z_KEY');
    expect(loadConfig(join(config.workspacesDir, 'config.json')).bots[0].otherSecrets).toEqual({ A_KEY: 'private-new' });
    expect(JSON.stringify(bots.list())).not.toContain('private');
  });

  it('rejects invalid custom secrets before changing the bot', () => {
    const { config } = host();
    for (const key of ['PATH', 'node_options', 'GH_TOKEN', 'LINEAR_API_KEY', 'GIT_CONFIG_COUNT', '__proto__', 'BAD-KEY']) {
      expect(() => bots.save(null, { name: 'Scout', otherSecrets: { [key]: 'private' } })).toThrow();
    }
    expect(() => bots.save(null, { name: 'Scout', otherSecrets: { KEY: 'private\0value' } })).toThrow();
    expect(config.bots).toHaveLength(0);
    for (const line of ['KEY=other', 'private', 'BAD-KEY=private', 'EMPTY=']) {
      expect(() => parseBotSecrets('KEY=private\n' + line)).toThrow(/^Line 2: (?!.*private)/);
    }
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
