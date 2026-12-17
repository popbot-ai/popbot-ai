/**
 * Make or change a bot: its host, name and prompt, the repository and
 * GitHub account it works as, and the triggers that wake it — a list of
 * frames, each with its fields and an example of what it sends the bot.
 *
 * A new bot is made with one button (half a bot is no bot). An existing
 * one applies each change when the field is left, with a verdict inline.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { BotHostListing } from '@shared/ipc';
import type { BotTrigger, HostBotInfo, HostBotInput } from '@shared/hostProtocol';
import { DEFAULT_BOT_IDLE_MINUTES, DEFAULT_GITHUB_POLL_SECONDS } from '@shared/hostProtocol';
import { BOT_TEMPLATES } from '@shared/botTemplates';
import { parseBotSecrets } from '@shared/botSecrets';
import { slackManifest } from '@shared/slackManifest';
import { exampleWakeText } from '@shared/botTriggers';
import { useTranslation } from '../lib/i18n';
import { ConfirmDialog } from './ConfirmDialog';
import { IconSelect } from './IconSelect';

interface BotFormProps {
  hosts: BotHostListing[];
  /** The bot to change; absent to make one. */
  editing?: { hostId: string; bot: HostBotInfo };
  onClose: () => void;
  /** After a bot was made or changed. */
  onSaved: () => void;
}

type Verdict = { kind: 'saving' } | { kind: 'saved' } | { kind: 'error'; text: string } | null;

/** The picture as a small square thumbnail: centre-cropped and scaled
 *  to THUMB px, so it stays small in the host's config and listings. */
const THUMB = 128;
function thumbnail(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const side = Math.min(img.naturalWidth, img.naturalHeight);
      const canvas = document.createElement('canvas');
      canvas.width = THUMB;
      canvas.height = THUMB;
      const ctx = canvas.getContext('2d');
      if (!ctx || !side) return reject(new Error('that image could not be read'));
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, THUMB, THUMB);
      const png = canvas.toDataURL('image/png');
      // A photo compresses far better as JPEG.
      resolve(png.length > 60_000 ? canvas.toDataURL('image/jpeg', 0.88) : png);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('that file is not an image'));
    };
    img.src = url;
  });
}

/** A comma-separated list that keeps what is typed — a trailing comma,
 *  spaces — while handing the parsed list up as it changes. */
function ListField({ value, placeholder, onChange, onCommit }: {
  value: string[];
  placeholder: string;
  onChange: (list: string[]) => void;
  onCommit: () => void;
}): JSX.Element {
  const parse = (text: string): string[] => text.split(',').map((p) => p.trim()).filter(Boolean);
  const [text, setText] = useState(value.join(', '));
  // A change from outside (not this field's typing) replaces the text.
  const joined = value.join('\u0000');
  useEffect(() => {
    if (parse(text).join('\u0000') !== joined) setText(value.join(', '));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joined]);
  return (
    <input
      className="input"
      type="text"
      value={text}
      placeholder={placeholder}
      onChange={(e) => { setText(e.target.value); onChange(parse(e.target.value)); }}
      onBlur={onCommit}
      onKeyDown={(e) => { if (e.key === 'Enter') onCommit(); }}
    />
  );
}

/** The talks-to list as typed: names or ids, separated by commas. */
function parsePeers(text: string): string[] {
  return [...new Set(text.split(',').map((p) => p.trim()).filter(Boolean))];
}

let triggerSeq = 0;
function newTriggerId(): string {
  triggerSeq += 1;
  return `t${Date.now().toString(36)}${triggerSeq}`;
}

export function BotForm({ hosts, editing, onClose, onSaved }: BotFormProps): JSX.Element {
  const { t } = useTranslation();
  const reachable = hosts.filter((h) => h.reachable);
  const [hostId, setHostId] = useState(editing?.hostId ?? reachable[0]?.hostId ?? '');
  const [name, setName] = useState(editing?.bot.name ?? '');
  const [loop, setLoop] = useState(editing ? !!editing.bot.loop : !!reachable[0]?.botFeatures?.loops);
  const [idleMinutes, setIdleMinutes] = useState(editing?.bot.idleMinutes ?? DEFAULT_BOT_IDLE_MINUTES);
  const [loopAgent, setLoopAgent] = useState(editing?.bot.loopAgent ?? 'claude');
  const [copied, setCopied] = useState('');
  const [prompt, setPrompt] = useState(editing?.bot.prompt ?? '');
  const [repoId, setRepoId] = useState(editing?.bot.repoId ?? '');
  const [githubLogin, setGithubLogin] = useState(editing?.bot.githubLogin ?? '');
  const [email, setEmail] = useState(editing?.bot.email ?? '');
  const [avatar, setAvatar] = useState<string | null>(editing?.bot.avatar ?? null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [githubToken, setGithubToken] = useState('');
  const saves = useRef(Promise.resolve());
  const [tokens, setTokens] = useState<Partial<Record<'slackAppToken' | 'slackBotToken' | 'linearKey' | 'notionToken' | 'discordBotToken' | 'discordAccessToken', string>>>({});
  const [secretDraft, setSecretDraft] = useState('');
  const [showDraft, setShowDraft] = useState(false);
  const draft = useMemo(() => {
    try { return { values: parseBotSecrets(secretDraft), error: '' }; }
    catch (error) { return { values: undefined, error: (error as Error).message }; }
  }, [secretDraft]);
  const [stored, setStored] = useState(editing?.bot);
  const credential = (key: keyof typeof tokens, label: string, hint: string, saved?: boolean): JSX.Element => (
    <div className="field bot-credential">
      <label htmlFor={key}>{label}</label>
      <input id={key} type="password" autoComplete="new-password" className="input" value={tokens[key] ?? ''}
        placeholder={saved ? t('bots.form.tokenSet') : hint}
        onChange={e => setTokens({ ...tokens, [key]: e.target.value })}
        onBlur={() => { if (tokens[key]?.trim()) void apply(); }} />
      {saved && <button className="btn ghost sm" onClick={() => {
        setTokens(prev => ({ ...prev, [key]: '' }));
        void apply({ [key]: null });
      }}>Clear</button>}
    </div>
  );
  const [triggers, setTriggers] = useState<BotTrigger[]>(() => editing?.bot.triggers ?? []);
  const [peersText, setPeersText] = useState((editing?.bot.peers ?? []).join(', '));
  const [addOpen, setAddOpen] = useState(false);
  const [verdict, setVerdict] = useState<Verdict>(null);
  const [creating, setCreating] = useState(false);
  const [replacing, setReplacing] = useState<string | null>(null);
  const firstSlack = triggers.find(t => t.kind === 'slack');
  const slackCard = useRef<HTMLDivElement | null>(null);
  const listEnd = useRef<HTMLDivElement | null>(null);

  const host = hosts.find((h) => h.hostId === hostId) ?? null;
  /** The other bots on its host it could talk to. */
  const others = (host?.bots ?? []).filter((b) => b.id !== editing?.bot.id);
  const fallbackRepo = useMemo(() => (repoId ? `(${repoId}'s GitHub repository)` : null), [repoId]);

  useEffect(() => {
    if (!addOpen) return;
    const close = (): void => setAddOpen(false);
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [addOpen]);

  const input = (patch: Partial<HostBotInput> = {}): HostBotInput => ({
    name: name.trim(),
    prompt, loop, loopAgent, idleMinutes,
    repoId: repoId || null,
    githubLogin: githubLogin.trim() || null,
    email: email.trim() || null,
    avatar,
    triggers,
    peers: parsePeers(peersText),
    ...Object.fromEntries(Object.entries(tokens).filter(([, value]) => value.trim()).map(([key, value]) => [key, value.trim()])),
    ...(githubToken.trim() ? { githubToken: githubToken.trim() } : {}),
    ...patch,
  });

  /** An existing bot applies each change as it is made. */
  const apply = async (patch: Partial<HostBotInput> = {}): Promise<void> => {
    if (!editing) return;
    if (!(patch.name ?? name).trim()) return;
    setVerdict({ kind: 'saving' });
    const payload = input(patch);
    const result = saves.current.then(() => window.popbot.bots.save(editing.hostId, editing.bot.id, payload));
    saves.current = result.then(() => undefined, () => undefined);
    const res = await result;
    if (res.ok) {
      setVerdict({ kind: 'saved' });
      setStored(res.bot);
      if (patch.otherSecrets && patch.otherSecrets === draft.values) {
        setSecretDraft(current => current === secretDraft ? '' : current);
        setShowDraft(false);
      }
      setTokens(current => Object.fromEntries(Object.entries(current).filter(([key, value]) => value !== tokens[key as keyof typeof tokens])));
      if (githubToken) setGithubToken('');
      onSaved();
    } else {
      setVerdict({ kind: 'error', text: res.error });
    }
  };

  const create = async (): Promise<void> => {
    if (!hostId || !name.trim() || draft.error) return;
    setCreating(true);
    setVerdict(null);
    const res = await window.popbot.bots.save(hostId, null, input(secretDraft.trim() ? { otherSecrets: draft.values } : {}));
    setCreating(false);
    if (res.ok) {
      onSaved();
      onClose();
    } else {
      setVerdict({ kind: 'error', text: res.error });
    }
  };

  const setTrigger = (id: string, next: BotTrigger, applyNow = false): void => {
    const list = triggers.map((x) => (x.id === id ? next : x));
    setTriggers(list);
    if (applyNow) void apply({ triggers: list });
  };

  const removeTrigger = (id: string): void => {
    const list = triggers.filter((x) => x.id !== id);
    setTriggers(list);
    void apply({ triggers: list });
  };

  const addTrigger = (kind: BotTrigger['kind']): void => {
    const trigger: BotTrigger = kind === 'github'
      ? { id: newTriggerId(), kind: 'github', repo: null, labels: [], pollSeconds: DEFAULT_GITHUB_POLL_SECONDS }
      : kind === 'linear' ? { id: newTriggerId(), kind, team: '', label: '', pollSeconds: 60, profile: 'DEFAULT', prompt: '', reply: false }
      : kind === 'slack' ? { id: newTriggerId(), kind, botName: name, channels: [], users: [], profile: 'DEFAULT', enabled: false, prompt: '', reply: true }
      : { id: newTriggerId(), kind: 'cron', schedule: '0 9 * * 1-5', message: '' };
    setTriggers((prev) => [...prev, trigger]);
    if (kind === 'slack' || kind === 'cron') void apply({ triggers: [...triggers, trigger] });
    setAddOpen(false);
    // A new GitHub trigger has no labels yet; it is applied once it does.
    setTimeout(() => listEnd.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }), 0);
  };

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="modal bot-form" data-screen-label="Modal · bot">
        <div className="modal-head">
          <h2>{editing ? t('bots.form.editTitle', { name: editing.bot.name }) : t('bots.form.newTitle')}</h2>
          <span style={{ flex: 1 }} />
          {verdict && (
            <span className={`bot-form-verdict ${verdict.kind}`}>
              {verdict.kind === 'saving' ? t('common.saving') : verdict.kind === 'saved' ? t('common.saved') : verdict.text}
            </span>
          )}
          <button className="btn ghost sm" onClick={onClose} title={t('common.close')}>×</button>
        </div>
        <div className="modal-body bot-form-body">
          <div className="field">
            <label>{t('bots.form.host')}</label>
            {editing ? (
              <span className="bot-form-static">{host?.hostName ?? editing.hostId}</span>
            ) : (
              <IconSelect
                block
                value={hostId}
                placeholder={t('bots.form.noHosts')}
                onChange={(id) => { setHostId(id); setRepoId(''); setTokens({}); setGithubToken(''); setSecretDraft(''); setShowDraft(false); }}
                options={hosts.map((h) => ({
                  id: h.hostId,
                  label: h.hostName,
                  icon: <i className={`fa-solid fa-server tracker-dd-ico-fa host-ico${h.reachable ? '' : ' off'}`} />,
                  ...(h.reachable ? {} : { detail: t('bots.hostOff'), disabled: true }),
                }))}
              />
            )}
          </div>
          <div className="field">
            <label>{t('bots.form.name')}</label>
            <input
              className="input"
              type="text"
              value={name}
              placeholder={t('bots.form.namePlaceholder')}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => void apply()}
              onKeyDown={(e) => { if (e.key === 'Enter') void apply(); }}
            />
          </div>
          <div className="field bot-run-mode">
            <label>Run mode</label>
            <label className="loop-check"><input type="checkbox" checked={loop}
              onChange={e => { setLoop(e.target.checked); void apply({ loop: e.target.checked }); }} />New chat on trigger (loop)</label>
            <select className="input" aria-label="Bot agent" value={loopAgent} onChange={e => {
              const agent = e.target.value === 'codex' ? 'codex' : 'claude';
              setLoopAgent(agent); void apply({ loopAgent: agent });
            }}><option value="claude">Claude</option><option value="codex">Codex</option></select>
          </div>
          {loop && <div className="field"><label>Close after</label><div className="bot-trigger-inline">
            <input className="input" type="number" min={1} value={idleMinutes}
              onChange={e => setIdleMinutes(Number(e.target.value))} onBlur={() => {
                const minutes = Math.max(1, Math.floor(idleMinutes) || DEFAULT_BOT_IDLE_MINUTES);
                setIdleMinutes(minutes); void apply({ idleMinutes: minutes });
              }} /> minutes idle
          </div></div>}
          {loop && <div className="bot-form-hint indented">Each activation opens a numbered chat with these instructions and the trigger prompt. Slack threads stay open until the idle timeout. For other triggers, a final line of *****TASK COMPLETE***** closes the chat. Only connect trusted sources. These agents can run tools unattended.</div>}
          {!loop && <div className="bot-form-hint indented">All triggers share one persistent chat and its context. Use separate chats for unrelated audiences.</div>}
          {host?.reachable && !(host.botFeatures?.loops ?? !!host.accounts) && <div className="bot-form-hint warn">
            {host.hostName} is running an older daemon. Update popbot-host before saving a loop, Slack or Linear trigger.
          </div>}
          <div className="field">
            <label>{t('bots.form.picture')}</label>
            <div className="bot-form-avatar-row">
              <button className="bot-avatar lg" onClick={() => fileRef.current?.click()} title={t('bots.form.pictureUpload')}>
                {avatar ? <img src={avatar} alt="" /> : <i className="fa-solid fa-robot" />}
              </button>
              <button className="btn ghost sm" onClick={() => fileRef.current?.click()}>{t('bots.form.pictureUpload')}</button>
              {avatar && (
                <button className="btn ghost sm" onClick={() => { setAvatar(null); void apply({ avatar: null }); }}>
                  {t('bots.form.pictureRemove')}
                </button>
              )}
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  void thumbnail(file).then((url) => {
                    setAvatar(url);
                    void apply({ avatar: url });
                  }).catch((err: unknown) => setVerdict({ kind: 'error', text: err instanceof Error ? err.message : String(err) }));
                }}
              />
            </div>
          </div>
          <div className="field stack">
            <label>
              {t('bots.form.prompt')}
              <span className="bot-form-templates">
                {t('bots.form.startFrom')}
                {BOT_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.id}
                    className="btn ghost sm"
                    onClick={() => {
                      if (prompt.trim()) {
                        setReplacing(tpl.prompt);
                        return;
                      }
                      setPrompt(tpl.prompt);
                      void apply({ prompt: tpl.prompt });
                    }}
                  >
                    {t(`bots.template.${tpl.id}`)}
                  </button>
                ))}
              </span>
            </label>
            <textarea
              className="input bot-form-prompt"
              value={prompt}
              placeholder={t('bots.form.promptPlaceholder')}
              onChange={(e) => setPrompt(e.target.value)}
              onBlur={() => void apply()}
            />
          </div>
          <div className="field">
            <label>{t('bots.form.repo')}</label>
            <IconSelect
              block
              value={repoId}
              onChange={(id) => { setRepoId(id); void apply({ repoId: id || null }); }}
              options={[
                { id: '', label: t('bots.form.noRepo'), icon: <i className="fa-regular fa-folder tracker-dd-ico-fa" /> },
                ...(host?.repos ?? []).map((r) => ({
                  id: r.id,
                  label: r.id,
                  icon: <i className="fa-solid fa-code-branch tracker-dd-ico-fa" />,
                  detail: r.defaultBase,
                })),
              ]}
            />
          </div>
          <div className="bot-form-triggers-head"><i className="fa-brands fa-github" /> GitHub</div>
          <div className="field">
            <label>{t('bots.form.githubLogin')}</label>
            <input
              className="input"
              type="text"
              value={githubLogin}
              placeholder={t('bots.form.githubLoginPlaceholder')}
              onChange={(e) => setGithubLogin(e.target.value)}
              onBlur={() => void apply()}
              onKeyDown={(e) => { if (e.key === 'Enter') void apply(); }}
            />
          </div>
          <div className="field">
            <label>{t('bots.form.email')}</label>
            <input
              className="input"
              type="email"
              value={email}
              // Empty: the account's GitHub noreply address, which the host uses.
              placeholder={githubLogin.trim() ? `${githubLogin.trim().replace(/^@/, '')}@users.noreply.github.com` : t('bots.form.emailPlaceholder')}
              onChange={(e) => setEmail(e.target.value)}
              onBlur={() => void apply()}
              onKeyDown={(e) => { if (e.key === 'Enter') void apply(); }}
            />
          </div>
          <div className="field">
            <label>{t('bots.form.githubToken')}</label>
            <input
              className="input"
              type="password"
              value={githubToken}
              placeholder={stored?.hasToken ? t('bots.form.tokenSet') : t('bots.form.tokenPlaceholder')}
              onChange={(e) => setGithubToken(e.target.value)}
              onBlur={() => { if (githubToken.trim()) void apply(); }}
              onKeyDown={(e) => { if (e.key === 'Enter' && githubToken.trim()) void apply(); }}
            />
          </div>

          <div className="bot-integration-actions">
            <button className="btn sm" onClick={() => addTrigger('github')}>+ GitHub PR trigger</button>
          </div>
          <div className="bot-form-triggers-head"><i className="fa-brands fa-slack" /> Slack</div>
          {credential('slackAppToken', 'App token', 'xapp-… · connections:write', stored?.hasSlackAppToken)}
          {credential('slackBotToken', 'Bot token', 'xoxb-… · OAuth & Permissions', stored?.hasSlackBotToken)}
          <div className="bot-integration-actions">
            <button className="btn sm" onClick={() => firstSlack
              ? slackCard.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
              : addTrigger('slack')}>
              {firstSlack ? 'View Slack trigger' : '+ Slack mentions, DMs & replies'}
            </button>
            <button className="btn ghost sm" onClick={() => void navigator.clipboard.writeText(slackManifest(name))
              .then(() => setCopied('setup')).catch(() => setVerdict({ kind: 'error', text: 'Could not copy the Slack manifest.' }))}>
              {copied === 'setup' ? 'Manifest copied' : 'Copy Slack manifest'}
            </button>
            <button className="btn ghost sm" onClick={() => window.open('https://api.slack.com/apps', '_blank')}>Open Slack apps ↗</button>
          </div>
          <div className="bot-form-triggers-head"><i className="fa-solid fa-ticket" /> Linear</div>
          {credential('linearKey', 'API key', 'Available to the bot as LINEAR_API_KEY', stored?.hasLinearKey)}
          <div className="bot-integration-actions">
            <button className="btn sm" onClick={() => addTrigger('linear')}>+ Linear ticket trigger</button>
          </div>
          <div className="bot-form-triggers-head"><i className="fa-solid fa-book" /> Notion</div>
          {credential('notionToken', 'Personal access token', 'Available to the bot as NOTION_TOKEN', stored?.hasNotionToken)}
          <div className="bot-form-triggers-head"><i className="fa-brands fa-discord" /> Discord</div>
          {credential('discordBotToken', 'Bot token', 'Available to the bot as DISCORD_BOT_TOKEN', stored?.hasDiscordBotToken)}
          {credential('discordAccessToken', 'OAuth2 access token', 'Available to the bot as DISCORD_ACCESS_TOKEN', stored?.hasDiscordAccessToken)}
          <div className="bot-form-hint">Use a Discord bot token or an OAuth2 access token. Never enter a browser session token. Replace expired OAuth2 tokens manually.</div>
          <div className="bot-form-triggers-head"><label htmlFor="other-secrets"><i className="fa-solid fa-key" /> Other secrets</label></div>
          {stored?.otherSecretNames?.map(key => (
            <div className="bot-secret-row" key={key}>
              <code>{key}</code>
              <button className="btn ghost sm" aria-label={`Clear ${key}`} disabled={verdict?.kind === 'saving'}
                onClick={() => void apply({ otherSecrets: { [key]: null } })}>Clear</button>
            </div>
          ))}
          <div className="bot-form-hint">Enter one KEY=value per line. Reuse a saved name to replace its value. New agent processes can read these environment variables.</div>
          <textarea id="other-secrets" rows={3} className="input bot-form-prompt bot-secrets" wrap="off"
            data-masked={!showDraft && !!secretDraft} autoComplete="off" spellCheck={false} autoCapitalize="off"
            placeholder="SECRET_KEY=value" value={secretDraft} onChange={e => setSecretDraft(e.target.value)} />
          {draft.error && <div role="alert" className="bot-form-hint warn">{draft.error}</div>}
          <div className="bot-secret-row">
            <button className="btn ghost sm" aria-pressed={showDraft} onClick={() => setShowDraft(!showDraft)}>
              {showDraft ? 'Hide entries' : 'Show entries'}
            </button>
            {editing && <button className="btn sm" disabled={!secretDraft.trim() || !!draft.error || verdict?.kind === 'saving' || !name.trim()}
              onClick={() => void apply({ otherSecrets: draft.values })}>Save secrets</button>}
          </div>
          <div className="bot-form-hint">Credentials are stored in this bot’s host config. Use a trusted host and connection. Slack and Linear can also use host environment profiles.</div>
          <div className="bot-form-triggers-head">Bot messaging</div>
          <div className="field">
            <label>{t('bots.form.talksTo')}</label>
            <input
              className="input"
              type="text"
              value={peersText}
              placeholder={t('bots.form.talksToPlaceholder')}
              onChange={(e) => setPeersText(e.target.value)}
              onBlur={() => void apply({ peers: parsePeers(peersText) })}
              onKeyDown={(e) => { if (e.key === 'Enter') void apply({ peers: parsePeers(peersText) }); }}
            />
          </div>
          {others.length > 0 && (
            <div className="bot-form-peers">
              {others.map((b) => {
                const on = parsePeers(peersText).some((p) => p.toLowerCase() === b.id.toLowerCase() || p.toLowerCase() === b.name.toLowerCase());
                return (
                  <button
                    key={b.id}
                    className={`pill ${on ? 'run' : 'muted'} bot-form-peer`}
                    title={on ? t('bots.form.peerRemove') : t('bots.form.peerAdd')}
                    onClick={() => {
                      const current = parsePeers(peersText);
                      const next = on
                        ? current.filter((p) => p.toLowerCase() !== b.id.toLowerCase() && p.toLowerCase() !== b.name.toLowerCase())
                        : [...current, b.id];
                      setPeersText(next.join(', '));
                      void apply({ peers: next });
                    }}
                  >
                    {on ? '✓ ' : '+ '}{b.name}
                  </button>
                );
              })}
            </div>
          )}
          <div className="bot-form-hint">{t('bots.form.talksToHint')}</div>

          <div className="bot-form-triggers-head">{t('bots.form.triggers')}</div>
          {triggers.length === 0 && <div className="bot-form-hint">{t('bots.form.noTriggers')}</div>}
          {triggers.map((trigger) => (
            <div className="bot-trigger" key={trigger.id} ref={trigger === firstSlack ? slackCard : undefined}>
              <div className="bot-trigger-head">
                <i className={trigger.kind === 'github' ? 'fa-brands fa-github' : trigger.kind === 'slack' ? 'fa-brands fa-slack' : trigger.kind === 'linear' ? 'fa-solid fa-ticket' : 'fa-regular fa-clock'} />
                <span>{trigger.kind === 'linear' ? 'Linear tickets' : trigger.kind === 'slack' ? 'Slack mentions, DMs & replies' : trigger.kind === 'github' ? t('bots.trigger.github') : t('bots.trigger.cron')}</span>
                <span style={{ flex: 1 }} />
                <button className="bot-trigger-delete" title={t('bots.trigger.delete')} onClick={() => removeTrigger(trigger.id)}>
                  <i className="fa-regular fa-trash-can" />
                </button>
              </div>
              {trigger.kind === 'github' ? (
                <>
                  <div className="field">
                    <label>{t('bots.trigger.repo')}</label>
                    <input
                      className="input"
                      type="text"
                      value={trigger.repo ?? ''}
                      placeholder={repoId ? t('bots.trigger.repoFromBot') : 'owner/name'}
                      onChange={(e) => setTrigger(trigger.id, { ...trigger, repo: e.target.value || null })}
                      onBlur={() => void apply()}
                    />
                  </div>
                  <div className="field">
                    <label>{t('bots.trigger.labels')}</label>
                    <ListField
                      value={trigger.labels}
                      placeholder={t('bots.trigger.labelsPlaceholder')}
                      onChange={(labels) => setTrigger(trigger.id, { ...trigger, labels })}
                      onCommit={() => void apply()}
                    />
                  </div>
                  <div className="bot-form-hint indented">{t('bots.trigger.labelsHint')}</div>
                  <div className="field">
                    <label>{t('bots.trigger.every')}</label>
                    <div className="bot-trigger-inline">
                      <input
                        className="input"
                        type="number"
                        min={15}
                        value={trigger.pollSeconds}
                        onChange={(e) => setTrigger(trigger.id, { ...trigger, pollSeconds: Number(e.target.value) || DEFAULT_GITHUB_POLL_SECONDS })}
                        onBlur={() => void apply()}
                      />
                      <span>{t('bots.trigger.seconds')}</span>
                    </div>
                  </div>
                </>
              ) : trigger.kind === 'cron' ? (
                <>
                  <div className="field">
                    <label>{t('bots.trigger.schedule')}</label>
                    <input
                      className="input"
                      type="text"
                      value={trigger.schedule}
                      placeholder="0 9 * * 1-5"
                      title={t('bots.trigger.scheduleHelp')}
                      onChange={(e) => setTrigger(trigger.id, { ...trigger, schedule: e.target.value })}
                      onBlur={() => void apply()}
                    />
                  </div>
                  <div className="field">
                    <label>{t('bots.trigger.message')}</label>
                    <input
                      className="input"
                      type="text"
                      value={trigger.message}
                      placeholder={t('bots.trigger.messagePlaceholder')}
                      onChange={(e) => setTrigger(trigger.id, { ...trigger, message: e.target.value })}
                      onBlur={() => void apply()}
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="field"><label>Host profile</label><input className="input" value={trigger.profile}
                    onChange={e => setTrigger(trigger.id, { ...trigger, profile: e.target.value.toUpperCase() })} onBlur={() => void apply()} /></div>
                  <div className="bot-form-hint indented">DEFAULT uses this bot’s credentials. For a host environment profile, set POPBOT_LOOP_{trigger.profile || 'DEFAULT'}_{trigger.kind === 'linear' ? 'LINEAR_KEY' : 'SLACK_APP_TOKEN and the matching SLACK_BOT_TOKEN'} on the host.</div>
                  {trigger.kind === 'linear' ? <>
                    <div className="field"><label>Team key</label><input className="input" value={trigger.team} placeholder="ENG"
                      onChange={e => setTrigger(trigger.id, { ...trigger, team: e.target.value })} onBlur={() => void apply()} /></div>
                    <div className="field"><label>Issue label</label><input className="input" value={trigger.label} placeholder="ready-for-bot"
                      onChange={e => setTrigger(trigger.id, { ...trigger, label: e.target.value })} onBlur={() => void apply()} /></div>
                    <div className="field"><label>Poll seconds</label><input className="input" type="number" min={15} value={trigger.pollSeconds}
                      onChange={e => setTrigger(trigger.id, { ...trigger, pollSeconds: Number(e.target.value) })} onBlur={() => void apply()} /></div>
                    <div className="bot-form-hint indented">The first check starts a chat for every matching open ticket.</div>
                  </> : <>
                    <div className="bot-form-hint">
                      {trigger.users.length ? 'Only listed users' : 'Anyone'} can start agent tasks by DM or @mention and reply without another mention in threads the bot has joined
                      {trigger.channels.length ? ' in listed conversations only.' : ' in any conversation the bot can access.'}
                    </div>
                    <div className="bot-form-hint">For DMs, subscribe to message.im and add the im:history bot scope. Add files:read for uploaded images, then reinstall the Slack app.</div>
                    <details>
                      <summary className="bot-form-hint" style={{ cursor: 'pointer' }}>Restrict access (optional)</summary>
                      <div className="bot-form-hint">Enter comma-separated IDs. Leave either field blank to allow all.</div>
                      <div className="field"><label>Channel IDs</label><ListField value={trigger.channels} placeholder="All joined channels and DMs"
                        onChange={channels => setTrigger(trigger.id, { ...trigger, channels })} onCommit={() => void apply()} /></div>
                      <div className="field"><label>Trusted user IDs</label><ListField value={trigger.users} placeholder="All users"
                        onChange={users => setTrigger(trigger.id, { ...trigger, users })} onCommit={() => void apply()} /></div>
                    </details>
                    <button type="button" className="btn sm"
                      onClick={() => setTrigger(trigger.id, { ...trigger, enabled: !trigger.enabled }, true)}>
                      <i className="fa-brands fa-slack" /> {trigger.enabled ? 'Deactivate Slackbot' : editing ? 'Activate Slackbot' : 'Activate when created'}
                    </button>
                  </>}
                  <label className="loop-check"><input type="checkbox" checked={trigger.reply}
                    onChange={e => setTrigger(trigger.id, { ...trigger, reply: e.target.checked }, true)} />
                    {trigger.kind === 'slack' ? 'Send answers to the Slack thread' : 'Post the final answer as a Linear comment'}</label>
                </>
              )}
              {trigger.kind !== 'cron' && <div className="field stack"><label>Activation prompt</label>
                <textarea className="input" rows={3} value={trigger.prompt ?? ''} placeholder="Additional instructions for this trigger"
                  onChange={e => setTrigger(trigger.id, { ...trigger, prompt: e.target.value })} onBlur={() => void apply()} />
              </div>}
              <div className="bot-trigger-sends">
                <div className="bot-trigger-sends-label">
                  {trigger.kind === 'github' ? t('bots.trigger.sendsGithub') : trigger.kind === 'cron' ? t('bots.trigger.sendsCron') : 'Example event'}
                </div>
                <pre>{exampleWakeText(trigger, fallbackRepo)}</pre>
              </div>
            </div>
          ))}
          <div className="bot-trigger-add" ref={listEnd}>
            <button
              className="btn sm"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() => setAddOpen((v) => !v)}
            >
              <i className="fa-solid fa-plus" /> {t('bots.form.addTrigger')} <i className="fa-solid fa-caret-down" />
            </button>
            {addOpen && (
              <div className="git-context-menu bot-trigger-add-menu" onMouseDown={(e) => e.stopPropagation()}>
                <button className="git-menu-item" onClick={() => addTrigger('github')}>
                  <i className="fa-brands fa-github" /> {t('bots.trigger.github')}
                </button>
                <button className="git-menu-item" onClick={() => addTrigger('linear')}><i className="fa-solid fa-ticket" /> Linear tickets</button>
                <button className="git-menu-item" onClick={() => addTrigger('slack')}><i className="fa-brands fa-slack" /> {firstSlack ? 'Add another Slack trigger' : 'Slack mentions & DMs'}</button>
                <button className="git-menu-item" onClick={() => addTrigger('cron')}>
                  <i className="fa-regular fa-clock" /> {t('bots.trigger.cron')}
                </button>
              </div>
            )}
          </div>
        </div>
        {replacing !== null && (
          <ConfirmDialog
            title={t('bots.form.replaceTitle')}
            message={t('bots.form.replacePrompt')}
            confirmLabel={t('bots.form.replace')}
            destructive
            onCancel={() => setReplacing(null)}
            onConfirm={() => {
              const next = replacing;
              setReplacing(null);
              setPrompt(next);
              void apply({ prompt: next });
            }}
          />
        )}
        {!editing && (
          <div className="modal-foot">
            <button className="btn ghost" onClick={onClose}>{t('common.cancel')}</button>
            <button className="btn primary" disabled={creating || !hostId || !name.trim() || !!draft.error} onClick={() => void create()}>
              {creating ? t('bots.form.creating') : t('bots.form.create')}
            </button>
          </div>
        )}
      </div>
    </>
  );
}
