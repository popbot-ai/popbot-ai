import type { ClaudeAccountSecret } from '../main/agents/claudeAuth';
import type { CodexAccountSecret } from '../main/agents/codexAuth';

// These accounts belong exclusively to this daemon. Only the label and
// opaque id are advertised to desktops. Never pass tokens to child shells.
export function takeHostAccounts(env = process.env) {
  const claude: ClaudeAccountSecret[] = [];
  const codex: CodexAccountSecret[] = [];
  for (const [key, value] of Object.entries(env)) {
    const match = /^POPBOT_(CLAUDE|CODEX)_ACCOUNT_([A-Z0-9_]+)$/.exec(key);
    if (!match || !value) continue;
    delete env[key];
    const label = match[2];
    const id = 'host:' + label;
    if (match[1] === 'CLAUDE') claude.push({ id, label, token: value.trim() });
    else {
      let data: Partial<CodexAccountSecret>;
      try { data = JSON.parse(value); } catch { throw new Error(`Invalid JSON in ${key}`); }
      if (!data?.accessToken || !data.chatgptAccountId) throw new Error(`Missing accessToken or chatgptAccountId in ${key}`);
      codex.push({ id, label, accessToken: data.accessToken, chatgptAccountId: data.chatgptAccountId, planType: data.planType ?? null });
    }
  }
  return { claude, codex };
}
