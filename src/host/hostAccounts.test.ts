import { expect, it } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { activeClaudeToken, failOverFromExhausted, setClaudeAccounts } from '../main/agents/claudeAuth';
import { activeCodexAccountId, setCodexAccounts } from '../main/agents/codexAuth';
import { defaultConfig, loadConfig } from './config';
import { HostBots } from './bots';
import { HostSessions } from './sessions';
import type { HostWorkspaces } from './workspaces';
import { createHostServer } from './server';

it('limits each provider to the assigned pool across sync, failover and restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pb-accounts-'));
  const config = { ...defaultConfig(), workspacesDir: dir };
  const configPath = join(dir, 'host.json');
  const workspaces = {} as HostWorkspaces;
  const cli = { claude: null, codex: null };
  const sessions = new HostSessions(config, cli, workspaces);
  const bots = new HostBots(config, configPath, sessions);
  const server = createHostServer({ config, configPath, workspaces, sessions, bots, cli, version: 'test' });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1/';
  const call = async (path: string, body?: object) => {
    const response = await fetch(url + path, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + config.token },
      body: body && JSON.stringify(body) });
    expect(response.status).toBe(200);
    return response.json();
  };
  const accounts = ['mac', 'pc', 'backup'].map(id => ({ id, label: id, token: 'secret-' + id }));
  try {
    await call('claude-accounts', { accounts, activeId: 'mac' });
    expect(activeClaudeToken()).toBeNull();
    await call('account-selection', { agent: 'claude', id: 'pc', ids: ['pc', 'backup'] });
    await expect(sessions.spawn('test', { agent: 'claude', rules: { chat: [], global: [] } })).rejects.toThrow(/Waiting for the selected/);
    await call('claude-accounts', { accounts, activeId: 'mac' });
    expect(activeClaudeToken()).toBe('secret-pc');
    expect(failOverFromExhausted('pc', Date.now() + 100000)).toMatchObject({ to: 'backup' });
    expect(failOverFromExhausted('backup', Date.now() + 100000)).toMatchObject({ kind: 'none-left' });
    await call('account-selection', { agent: 'codex', id: 'second', ids: ['second'] });
    await call('codex-accounts', { activeId: 'mac', accounts: [{ id: 'second', label: 'second', accessToken: 'secret-access', chatgptAccountId: 'team' }] });
    expect(activeCodexAccountId()).toBe('second');
    const info = JSON.stringify(await call('info'));
    expect(info).not.toContain('secret-');
    expect(info).not.toContain('"mac"');
    expect(readFileSync(configPath, 'utf8')).not.toContain('secret-');
    expect(loadConfig(configPath).accountPools).toEqual({ claude: ['pc', 'backup'], codex: ['second'] });
  } finally {
    bots.stop();
    server.close();
    setClaudeAccounts([], null);
    setCodexAccounts([], null);
  }
});
