/** Keep process controls, account selection and built-in credentials out of custom settings. */
const reserved = /^(?:(?:POPBOT|GIT|GH|CODEX|CLAUDE|NODE|DYLD|LD|BASH|ELECTRON|PYTHON|XDG)_|(?:PATH|PATHEXT|HOME|USERPROFILE|SHELL|ENV|COMSPEC|SYSTEMROOT|WINDIR|TMP|TEMP|TMPDIR|IFS|PWD|ZDOTDIR|GITHUB_TOKEN|LINEAR_API_KEY|NOTION_TOKEN|DISCORD_BOT_TOKEN|DISCORD_ACCESS_TOKEN)$)/i;

function validateName(name: string): void {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || name in Object.prototype) {
    throw new Error('Use letters, digits and underscores. Start with a letter or underscore.');
  }
  if (reserved.test(name)) throw new Error('This name is reserved for the host or a built-in credential.');
}

export function parseBotSecrets(text: string): Record<string, string> {
  const entries = new Map<string, string>();
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const split = line.indexOf('=');
    const name = line.slice(0, split).trim();
    const value = line.slice(split + 1);
    try {
      if (split < 1 || !value.trim() || /[\0\r]/.test(value)) throw new Error('Enter KEY=value with a nonempty value.');
      validateName(name);
      if (entries.has(name)) throw new Error('Duplicate secret name.');
      entries.set(name, value);
    } catch (error) {
      throw new Error(`Line ${i + 1}: ${(error as Error).message}`);
    }
  }
  return Object.fromEntries(entries);
}

/** Validate on the host too, including when loading a hand-edited config. */
export function mergeBotSecrets(existing: Record<string, string> = {}, patch: unknown = {}): Record<string, string> {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Expected a map of bot secrets.');
  const result = { ...existing };
  for (const [name, value] of Object.entries(patch)) {
    validateName(name);
    if (value === null) delete result[name];
    else if (typeof value === 'string' && value.trim() && !/[\0\r\n]/.test(value)) result[name] = value;
    else throw new Error('Each secret needs a nonempty single-line value.');
  }
  return result;
}
