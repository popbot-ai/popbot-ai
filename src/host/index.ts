/**
 * popbot-host — run PopBot chats on this box for a desktop elsewhere.
 *
 *   popbot-host --init [--repo id=/path ...]   write ~/.popbot-host/config.json
 *   popbot-host [--config path] [--port n] [--bind addr] [--token t]
 *
 * The desktop keeps every transcript, search index and setting; this
 * process runs the `claude` / `codex` CLIs it finds on PATH, in
 * checkouts listed in its config, and streams what they do. Its chats
 * and bots can still see and message each other with no desktop there.
 */
import { resolveCliPath } from '../main/agents/resolveCli';
import { adoptEnvClaudeToken } from '../main/agents/claudeAuth';
import { dlog } from '../main/diagLog';
import { resolveConfig } from './config';
import { startBotMcp } from './botMcp';
import { adoptLoopSecrets } from './loopIntegrations';
import { HostBots } from './bots';
import { startPopbotMcpServer } from '../main/mcp/server';
import { firstSentence } from '@shared/messageSummary';
import { createHostMailbox } from './hostMailbox';
import { localPopbotHandlers, popbotRoute } from './localPopbot';
import { startMcpRelay } from './mcpRelay';
import { createHostServer } from './server';
import { HostSessions } from './sessions';
import { HostWorkspaces } from './workspaces';

declare const __POPBOT_HOST_VERSION__: string | undefined;
const VERSION = typeof __POPBOT_HOST_VERSION__ === 'string' ? __POPBOT_HOST_VERSION__ : 'dev';

async function main(): Promise<void> {
  // The host's own Claude token, if its environment has one: the fallback
  // account until a desktop sends its accounts — and out of the
  // environment, so no agent's command inherits it (agents/claudeAuth.ts).
  adoptEnvClaudeToken();
  adoptLoopSecrets();
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(
      'popbot-host [--init] [--config path] [--port n] [--bind addr] [--token t] [--name n] [--workspaces dir] [--repo id=/path]... [--slots id=N|ephemeral]...\n',
    );
    return;
  }
  const { config, path, created } = resolveConfig(argv);
  if (created) process.stdout.write(`Wrote ${path}\n`);
  if (argv.includes('--init')) {
    process.stdout.write(`Token: ${config.token}\nRepos: ${config.repos.map((r) => `${r.id}=${r.path}`).join(', ') || '(none; add with --repo id=/path)'}\n`);
    return;
  }
  const cli = {
    claude: await resolveCliPath('claude').catch(() => null),
    codex: await resolveCliPath('codex').catch(() => null),
  };
  const workspaces = new HostWorkspaces(config);
  workspaces.load();
  const sessions = new HostSessions(config, cli, workspaces);
  // Bots run whether or not a desktop is connected (bots.ts).
  const bots = new HostBots(config, path, sessions);
  sessions.useBots(bots);
  // A chat's popbot calls go to the desktop reading its stream; with none
  // there, the host answers them itself for its own chats and bots.
  // Its own mailboxes, for its chats while no desktop can be reached.
  const mail = createHostMailbox(config, sessions);
  mail.mailbox.start();
  bots.useChatInbox((chatId, botName, text) => {
    mail.mailbox.post({ to: chatId, from: null, senderName: botName, summary: firstSentence(text, 50), body: text });
  });
  const localPopbot = await startPopbotMcpServer(
    localPopbotHandlers({ hostName: config.name, version: VERSION, cli, repos: () => config.repos, sessions, workspaces, bots, mailbox: mail.mailbox }),
    { version: VERSION },
  );
  const mcpRelay = await startMcpRelay(popbotRoute(sessions, localPopbot.urlFor));
  sessions.useMcpRelay(mcpRelay.urlFor);
  const botMcp = await startBotMcp(bots, VERSION);
  bots.useMcp(botMcp.urlFor);
  const server = createHostServer({ config, version: VERSION, configPath: path, sessions, workspaces, bots, cli, mail });
  // Bound to a Tailscale address, the host can start before Tailscale has
  // brought it up (at boot, or as the machine wakes): it waits for the
  // address instead of crashing into the service layer's restart loop.
  let waitingForAddress = false;
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code !== 'EADDRNOTAVAIL') throw err;
    if (!waitingForAddress) {
      process.stdout.write(`popbot-host: ${config.bind} is not up yet; waiting for it\n`);
      dlog('host.waiting-for-address', { bind: config.bind });
      waitingForAddress = true;
    }
    setTimeout(() => server.listen(config.port, config.bind), 5_000);
  });
  server.once('listening', () => {
    process.stdout.write(
      `popbot-host ${VERSION} listening on http://${config.bind}:${config.port} as "${config.name}"\n` +
      // A first start made the token: say it once so `docker logs` (or
      // the terminal) has what PopBot needs.
      (created ? `  token:  ${config.token}\n` : '') +
      `  claude: ${cli.claude ?? 'not found'}\n  codex:  ${cli.codex ?? 'not found'}\n` +
      `  repos:  ${config.repos.map((r) => `${r.id}=${r.path} (${r.mode === 'ephemeral' ? 'ephemeral' : `${r.slotCount} slots as ${r.slotPrefix}-N`})`).join(', ') || '(none)'}\n` +
      `  bots:   ${config.bots.map((b) => `${b.id}${b.enabled ? '' : ' (paused)'}`).join(', ') || '(none)'}\n` +
      `  config: ${path}\n`,
    );
    dlog('host.listening', { bind: config.bind, port: config.port, repos: config.repos.length, bots: config.bots.length });
    bots.start();
  });
  server.listen(config.port, config.bind);
  const shutdown = async (): Promise<void> => {
    server.close();
    bots.stop();
    mail.mailbox.stop();
    await sessions.disposeAll();
    await mcpRelay.close();
    await localPopbot.close();
    await botMcp.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

// A crash says why before the process goes: the service layer restarts
// it (scripts/install-host-service.ps1), and the log is the only place
// the reason survives.
process.on('uncaughtException', (err) => {
  dlog('host.crash', { error: err instanceof Error ? err.stack ?? err.message : String(err) });
  process.stderr.write(`popbot-host: crashed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
  process.exit(1);
});
// A promise nobody awaited failing is logged, not fatal: one bot's bad
// turn must not take every chat on the host down with it.
process.on('unhandledRejection', (reason) => {
  dlog('host.unhandled-rejection', { error: reason instanceof Error ? reason.stack ?? reason.message : String(reason) });
});

main().catch((err) => {
  process.stderr.write(`popbot-host: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
