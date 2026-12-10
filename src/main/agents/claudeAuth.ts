/**
 * The Claude account PopBot's agents run on, in memory.
 *
 * A Claude Code login made with `claude auth login` has a fixed lifetime,
 * and every CLI process reads it once, at start: a re-login elsewhere
 * never reaches a session already running, and an unattended loop has
 * no one to sign it in again. So PopBot runs Claude on long-lived tokens
 * (`claude setup-token`, one year), one per account, with exactly one
 * account active — every chat runs on it, and switching moves them all.
 *
 * The desktop keeps the accounts (encrypted, claudeAccounts.ts) and sends
 * them to every host; this module is where each side holds them while
 * running. Never written to disk here; ClaudeBackend hands the active
 * token to each CLI it starts (on a file descriptor, not in its
 * environment) and answers the CLI's own requests for a fresh one.
 *
 * No Electron here: the host daemon runs this too.
 */

export interface ClaudeAccountSecret {
  id: string;
  label: string;
  token: string;
}

let accounts: ClaudeAccountSecret[] = [];
let activeId: string | null = null;
/** Limits reached: an account's (by its id) or one model's on an account
 *  (by limitKey), and until when. See "Out of usage". */
const limits = new Map<string, LimitMark>();
/** Accounts whose current token Claude has refused in a chat. */
const refused = new Set<string>();
/** When each account's current token was set here (ms). */
const tokenSetAt = new Map<string, number>();
/** A host's own CLAUDE_CODE_OAUTH_TOKEN, used until a desktop sends accounts. */
let envFallback: string | null = null;
const listeners = new Set<(token: string | null) => void>();

/** The account a session on `model` runs on: the active one — unless that
 *  model's own limit is reached there and another account still has some
 *  of it. No model given: the active account. */
function accountFor(model?: string | null, now = Date.now()): ClaudeAccountSecret | undefined {
  const active = accounts.find((a) => a.id === activeId);
  const family = modelFamily(model);
  if (!active || !family || !isModelLimited(active.id, family, now)) return active;
  return accounts.find((a) => a.id === nextAvailableAccount(active.id, now, family)) ?? active;
}

/** The token a Claude agent (on `model`) should be running on, or null: the
 *  CLI's own login (the Keychain / ~/.claude) applies. */
export function activeClaudeToken(model?: string | null): string | null {
  return accountFor(model)?.token ?? envFallback;
}

export function activeClaudeAccount(): { id: string; label: string } | null {
  const a = accounts.find((x) => x.id === activeId);
  return a ? { id: a.id, label: a.label } : envFallback ? { id: 'env', label: 'CLAUDE_CODE_OAUTH_TOKEN' } : null;
}

/** Replace the accounts. Listeners hear only when the active token changes.
 *  An active account known to be out of usage gives way to the next one
 *  that isn't (a desktop that hasn't heard yet must not switch a host
 *  back onto an exhausted account). */
export function setClaudeAccounts(next: ClaudeAccountSecret[], nextActiveId: string | null, now = Date.now()): boolean {
  const before = activeClaudeToken();
  const tokens = new Map(accounts.map((a) => [a.id, a.token]));
  accounts = next.filter((a) => typeof a.token === 'string' && a.token.length > 0);
  // A new token starts clean: what Claude refused was the one before.
  for (const a of accounts) {
    if (tokens.get(a.id) === a.token) continue;
    tokenSetAt.set(a.id, now);
    refused.delete(a.id);
  }
  for (const id of tokenSetAt.keys()) {
    if (!accounts.some((a) => a.id === id)) { tokenSetAt.delete(id); refused.delete(id); }
  }
  activeId = accounts.some((a) => a.id === nextActiveId) ? nextActiveId : null;
  if (activeId && isExhausted(activeId, now)) activeId = nextAvailableAccount(activeId, now) ?? activeId;
  const after = activeClaudeToken();
  if (after === before) return false;
  for (const l of listeners) {
    try { l(after); } catch { /* a listener's bug must not stop the others */ }
  }
  return true;
}

/** Host start-up: take CLAUDE_CODE_OAUTH_TOKEN from this process's
 *  environment as the fallback account, and remove it from the
 *  environment so the agents' own commands never inherit it. */
export function adoptEnvClaudeToken(): void {
  const token = process.env.CLAUDE_CODE_OAUTH_TOKEN?.trim();
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
  if (token) envFallback = token;
}

export function onActiveClaudeTokenChange(listener: (token: string | null) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// ── Out of usage ─────────────────────────────────────────────────────
//
// When an account runs out of usage, every chat moves to the next account
// that still has some; only when none has does a chat give up. An account
// is out until the reset its limit reported (or FALLBACK_OUT_MS).
//
// A limit on one model (Fable's weekly one) is not that: the account's
// other models go on. It is marked against that model on that account,
// and only chats on that model look for another account.

const FALLBACK_OUT_MS = 5 * 60 * 60_000;

/**
 * The account is out of usage — a plan limit, not a transient 429 — in
 * the words the CLI uses when it reports one as text ("You've hit your
 * limit · resets 5pm", "5-hour limit reached", "Claude AI usage limit
 * reached", "You've hit your org's monthly spend limit"). The structured
 * signal is the SDK's rate_limit_event; this catches a CLI that only says
 * it. Not "usage credits": a model the plan doesn't include is a
 * different account question.
 */
export const USAGE_LIMIT_TEXT = /usage limit|spend limit|hit your (?:usage )?limit|(?:5|five)[- ]hour limit|weekly limit|limit reached[^.]*reset/i;

/** A limit reached until `until` (ms); 0: known not to be. `at` is when that
 *  was learned — desktop and hosts exchange marks, and the latest stands. */
export interface LimitMark {
  until: number;
  at: number;
}

/** Models a plan limits on their own, beside the account's limits. */
export type ModelFamily = 'fable' | 'opus' | 'sonnet';

export function modelFamily(model: string | null | undefined): ModelFamily | null {
  return (/fable|opus|sonnet/i.exec(model ?? '')?.[0].toLowerCase() as ModelFamily | undefined) ?? null;
}

/**
 * The model a limit is for, or null: it is the whole account's. The CLI
 * names its limit types the same way: `seven_day` "weekly limit",
 * `seven_day_opus` "Opus limit", `seven_day_sonnet` "Sonnet limit",
 * `seven_day_overage_included` "Fable limit".
 */
export function limitedModel(limitType: string | null | undefined): ModelFamily | null {
  switch (limitType) {
    case 'seven_day_overage_included': return 'fable';
    case 'seven_day_opus': return 'opus';
    case 'seven_day_sonnet': return 'sonnet';
    default: return null;
  }
}

/** The same, from the CLI's words: "You've hit your Fable limit", or "…your
 *  monthly spend limit · … your Fable limit resets Dec 4". */
export function limitedModelInText(text: string): ModelFamily | null {
  return modelFamily(/\byour (?:fable|opus|sonnet) limit\b/i.exec(text)?.[0]);
}

function limitKey(id: string, family: ModelFamily): string {
  return `${id}/${family}`;
}

function isMarked(key: string, now: number): boolean {
  return (limits.get(key)?.until ?? 0) > now;
}

function mark(key: string, resetsAt: number | null, now: number): void {
  const until = Math.max(limits.get(key)?.until ?? 0, resetsAt && resetsAt > now ? resetsAt : now + FALLBACK_OUT_MS);
  limits.set(key, { until, at: now });
}

export function isExhausted(id: string, now = Date.now()): boolean {
  return isMarked(id, now);
}

export function isModelLimited(id: string, family: ModelFamily, now = Date.now()): boolean {
  return isMarked(limitKey(id, family), now);
}

/** The next account after `afterId` (in order, wrapping) not out of usage
 *  (nor, with `family`, at that model's limit). */
function nextAvailableAccount(afterId: string | null, now = Date.now(), family: ModelFamily | null = null): string | null {
  if (accounts.length === 0) return null;
  const start = Math.max(0, accounts.findIndex((a) => a.id === afterId));
  for (let i = 1; i <= accounts.length; i += 1) {
    const a = accounts[(start + i) % accounts.length];
    if (a.id !== afterId && !isExhausted(a.id, now) && !(family && isModelLimited(a.id, family, now))) return a.id;
  }
  return null;
}

export type UsageFailover =
  /** `family`: only that model's limit was reached — the chat that hit it
   *  moves, and no other. */
  | { kind: 'switched'; from: string; to: string; toLabel: string; family?: ModelFamily }
  | { kind: 'none-left'; earliestReset: number | null; family?: ModelFamily }
  /** Not on one of PopBot's accounts (the CLI's own login): nothing to switch to. */
  | { kind: 'no-accounts' };

/**
 * The active account is out of usage until `resetsAt` (ms, or unknown):
 * mark it, and move to the next account that isn't. Listeners hear the
 * new token as they would any switch. Calls for an account already marked
 * (another chat on the same account failing a moment later) don't move
 * the active account again.
 */
export function failOverFromExhausted(accountId: string | null, resetsAt: number | null, now = Date.now()): UsageFailover {
  const failed = accountId ?? activeId;
  if (!failed || !accounts.some((a) => a.id === failed)) return { kind: 'no-accounts' };
  mark(failed, resetsAt, now);
  if (activeId !== failed && activeId && !isExhausted(activeId, now)) {
    const label = accounts.find((a) => a.id === activeId)!.label;
    return { kind: 'switched', from: failed, to: activeId, toLabel: label };
  }
  const next = nextAvailableAccount(failed, now);
  if (!next) {
    const resets = accounts.map((a) => limits.get(a.id)?.until ?? 0).filter((t) => t > now);
    return { kind: 'none-left', earliestReset: resets.length > 0 ? Math.min(...resets) : null };
  }
  const before = activeClaudeToken();
  activeId = next;
  const after = activeClaudeToken();
  if (after !== before) {
    for (const l of listeners) {
      try { l(after); } catch { /* a listener's bug must not stop the others */ }
    }
  }
  return { kind: 'switched', from: failed, to: next, toLabel: accounts.find((a) => a.id === next)!.label };
}

/**
 * One model's limit is reached on an account: the account itself still has
 * usage, so nothing else moves. Sessions on that model start on another
 * account that has some (accountFor), if there is one.
 */
export function noteModelLimit(accountId: string | null, family: ModelFamily, resetsAt: number | null, now = Date.now()): UsageFailover {
  const failed = accountId ?? activeId;
  if (!failed || !accounts.some((a) => a.id === failed)) return { kind: 'no-accounts' };
  mark(limitKey(failed, family), resetsAt, now);
  const to = accountFor(family, now);
  if (to && to.id !== failed && !isModelLimited(to.id, family, now)) {
    return { kind: 'switched', from: failed, to: to.id, toLabel: to.label, family };
  }
  const resets = accounts.map((a) => limits.get(limitKey(a.id, family))?.until ?? 0).filter((t) => t > now);
  return { kind: 'none-left', earliestReset: resets.length > 0 ? Math.min(...resets) : null, family };
}

/** Accounts out of usage right now, and until when. */
export function exhaustedAccounts(now = Date.now()): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, m] of limits) if (!key.includes('/') && m.until > now) out[key] = m.until;
  return out;
}

const limitListeners = new Set<() => void>();

/** A limit marked here turned out not to hold (clearLimit). */
export function onClaudeLimitCleared(listener: () => void): () => void {
  limitListeners.add(listener);
  return () => limitListeners.delete(listener);
}

/**
 * The account (or, with `family`, that model on it) has usage after all:
 * Claude just answered on it, its sign-in was checked, or the user chose
 * it. The mark is kept as a cleared one, so a copy of the old mark on
 * another machine does not bring it back.
 */
export function clearLimit(id: string, family: ModelFamily | null = null, now = Date.now()): boolean {
  const key = family ? limitKey(id, family) : id;
  if (!isMarked(key, now)) return false;
  limits.set(key, { until: 0, at: now });
  for (const l of limitListeners) {
    try { l(); } catch { /* a listener's bug must not stop the others */ }
  }
  return true;
}

/** Every limit marked on an account: a new sign-in, or the user chose it. */
export function clearLimits(id: string, now = Date.now()): boolean {
  let cleared = false;
  for (const family of [null, 'fable', 'opus', 'sonnet'] as const) cleared = clearLimit(id, family, now) || cleared;
  return cleared;
}

/** How long a mark that no longer holds is still sent around. */
const KEEP_SPENT_MS = 14 * 24 * 60 * 60_000;

/** Every limit known here — sent between desktop and hosts, and saved. */
export function limitMarks(now = Date.now()): Record<string, LimitMark> {
  for (const [key, m] of limits) if (m.until <= now && m.at < now - KEEP_SPENT_MS) limits.delete(key);
  return Object.fromEntries(limits);
}

/** Adopt what another side knows (a host's reply, the saved list): for
 *  each limit, whichever was learned last. Says whether anything changed. */
export function adoptLimitMarks(marks: unknown): boolean {
  if (!marks || typeof marks !== 'object') return false;
  let changed = false;
  for (const [key, m] of Object.entries(marks as Record<string, Partial<LimitMark> | null>)) {
    if (typeof m?.until !== 'number' || typeof m.at !== 'number') continue;
    if ((limits.get(key)?.at ?? -1) >= m.at) continue;
    limits.set(key, { until: m.until, at: m.at });
    changed = true;
  }
  return changed;
}

/** The id of the account a session (on `model`) starts on, for tagging
 *  which account a limit hit. No model given: the active account's. */
export function activeClaudeAccountId(model?: string | null): string | null {
  return accountFor(model)?.id ?? null;
}

// ── A refused sign-in ────────────────────────────────────────────────
//
// When Claude refuses an account's token in a chat, the account is marked
// until that token is replaced, so the window can say which account needs
// signing in again. Nothing moves by itself, and the mark is kept in
// memory only: a token still refused is found again at the next failure.

const refusedListeners = new Set<(id: string) => void>();

/**
 * Claude refused this account's sign-in in a session started at
 * `sessionStartedAt` (ms). A session from before the account's current
 * token was set ran on the one before, so it says nothing about this one.
 * Listeners hear a new mark, not a repeat of one.
 */
export function noteClaudeAccountRefused(id: string, sessionStartedAt: number): void {
  const since = tokenSetAt.get(id);
  if (since === undefined || sessionStartedAt < since || refused.has(id)) return;
  refused.add(id);
  for (const l of refusedListeners) {
    try { l(id); } catch { /* a listener's bug must not stop the others */ }
  }
}

/** The same token was checked again and works: what was refused before
 *  no longer stands. (A changed token is cleared by setClaudeAccounts.) */
export function clearClaudeAccountRefused(id: string): void {
  refused.delete(id);
}

export function refusedClaudeAccounts(): string[] {
  return [...refused];
}

export function onClaudeAccountRefused(listener: (id: string) => void): () => void {
  refusedListeners.add(listener);
  return () => refusedListeners.delete(listener);
}
