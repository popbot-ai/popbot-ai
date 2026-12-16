import { SocketModeClient } from '@slack/socket-mode';
import { WebClient } from '@slack/web-api';
import type { LinearTrigger, SlackTrigger } from '@shared/hostProtocol';

// One namespace per service identity. Take secrets out of the environment
// before starting any agent or its shell, including ordinary host chats.
const secrets = new Map<string, string>();
export function adoptLoopSecrets(): void {
  for (const [key, value] of Object.entries(process.env)) {
    if (!/^POPBOT_LOOP_[A-Z0-9_]+_(SLACK_APP_TOKEN|SLACK_BOT_TOKEN|LINEAR_KEY)$/.test(key)) continue;
    if (value) secrets.set(key, value.trim());
    delete process.env[key];
  }
}

export function profileKey(profile: string, suffix: string): string {
  return `POPBOT_LOOP_${profile}_${suffix}`;
}

export function loopSecret(profile: string, suffix: string): string {
  const key = profileKey(profile, suffix);
  const token = secrets.get(key);
  if (!token) throw new Error(`Set ${key} on the host`);
  return token;
}

interface Ticket {
  id: string;
  identifier: string;
  title: string;
  description: string | null;
  url: string;
  state: { name: string };
}

async function linear<T>(profile: string, query: string, variables: object): Promise<T> {
  const response = await fetch('https://api.linear.app/graphql', {
    method: 'POST', signal: AbortSignal.timeout(20_000),
    headers: { 'Content-Type': 'application/json', Authorization: loopSecret(profile, 'LINEAR_KEY') },
    body: JSON.stringify({ query, variables }),
  });
  if (!response.ok) throw new Error(`Linear HTTP ${response.status}`);
  const result = await response.json() as { data?: T; errors?: { message: string }[] };
  if (!result.data || result.errors?.length) throw new Error(result.errors?.[0]?.message || 'Linear query failed');
  return result.data;
}

export async function tickets(t: LinearTrigger): Promise<Ticket[]> {
  const found: Ticket[] = [];
  let after: string | null = null;
  do {
    const page: { issues: { nodes: Ticket[]; pageInfo: { hasNextPage: boolean; endCursor: string } } } =
      await linear(t.profile, `query($team: String!, $label: String!, $after: String) {
        issues(first: 50, after: $after, filter: {
          team: { key: { eq: $team } }, labels: { name: { eq: $label } },
          state: { type: { nin: ["completed","canceled"] } }
        }) {
          nodes { id identifier title description url state { name } }
          pageInfo { hasNextPage endCursor }
        }
      }`, { team: t.team, label: t.label, after });
    found.push(...page.issues.nodes);
    after = page.issues.pageInfo.hasNextPage ? page.issues.pageInfo.endCursor : null;
  } while (after);
  return found;
}

export async function comment(profile: string, issueId: string, body: string): Promise<void> {
  const result = await linear<{ commentCreate: { success: boolean } }>(profile,
    'mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success } }',
    { input: { issueId, body } });
  if (!result.commentCreate.success) throw new Error('Linear did not accept the comment');
}

export interface SlackMessage {
  type: string;
  channel: string;
  ts: string;
  thread_ts?: string;
  text: string;
  user: string;
  subtype?: string;
  bot_id?: string;
}

export function accepts(t: SlackTrigger, e: SlackMessage): boolean {
  return t.enabled && !e.bot_id && !e.subtype && !!e.text && !!e.ts &&
    (e.type === 'app_mention' || (e.type === 'message' && !!e.thread_ts)) &&
    t.channels.includes(e.channel) && t.users.includes(e.user);
}

// Socket Mode load-balances envelopes between connections. Fan out locally
// so loops sharing a Slack app never steal one another's mentions.
export class SlackSockets {
  private connected = new Set<string>();

  isConnected(profile: string): boolean {
    return this.connected.has(profile);
  }

  private connections = new Map<string, SocketModeClient>();

  sync(profiles: Map<string, boolean>, receive: (profile: string, event: SlackMessage) => void,
    fail: (profile: string, error: unknown) => void): void {
    for (const [profile, socket] of this.connections) {
      if (profiles.has(profile)) continue;
      this.connections.delete(profile);
      this.connected.delete(profile);
      void socket.disconnect().catch(() => undefined);
    }
    for (const [profile, replies] of profiles) {
      if (this.connections.has(profile)) continue;
      try {
        if (replies) loopSecret(profile, 'SLACK_BOT_TOKEN');
        const socket = new SocketModeClient({ appToken: loopSecret(profile, 'SLACK_APP_TOKEN') });
        this.connections.set(profile, socket);
        socket.on('connected', () => {
          if (this.connections.get(profile) === socket) this.connected.add(profile);
        });
        socket.on('reconnecting', () => this.connected.delete(profile));
        socket.on('disconnected', () => {
          if (this.connections.get(profile) !== socket) return;
          this.connected.delete(profile);
          this.connections.delete(profile);
        });
        socket.on('slack_event', ({ ack, body }: { ack: () => Promise<void>; body: { event?: SlackMessage } }) => {
          void ack().catch(err => fail(profile, err));
          if (body?.event && this.connections.get(profile) === socket) receive(profile, body.event);
        });
        socket.on('error', err => fail(profile, err));
        const connect = async (): Promise<void> => {
          if (replies) {
            const api = new WebClient(loopSecret(profile, 'SLACK_BOT_TOKEN'), { retryConfig: { retries: 1 } });
            const auth = await api.auth.test();
            if (!auth.ok || !auth.bot_id) throw new Error('Slack bot token is invalid');
          }
          if (this.connections.get(profile) === socket) await socket.start();
        };
        void connect().catch(err => {
          if (!profiles.has(profile) || (this.connections.has(profile) && this.connections.get(profile) !== socket)) return;
          this.connected.delete(profile);
          this.connections.delete(profile);
          fail(profile, err);
        });
      } catch (err) { fail(profile, err); }
    }
  }

  stop(): void {
    this.sync(new Map(), () => {}, () => {});
  }
}

export async function replyInThread(profile: string, channel: string, thread: string, text: string): Promise<void> {
  const api = new WebClient(loopSecret(profile, 'SLACK_BOT_TOKEN'));
  const result = await api.chat.postMessage({ channel, thread_ts: thread, text, unfurl_links: false, unfurl_media: false });
  if (!result.ok) throw new Error(result.error ?? 'Slack post failed');
}
