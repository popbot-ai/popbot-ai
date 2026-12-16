import { HostAccountPicker } from './HostAccountPicker';
import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from 'react';
import {
  CLAUDE_MODELS,
  CLAUDE_MODEL_LABELS,
  CLAUDE_REASONING_EFFORTS,
  CODEX_MODELS,
  CODEX_MODEL_LABELS,
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_CLAUDE_REASONING_EFFORT,
  DEFAULT_CODEX_MODEL,
  DEFAULT_CODEX_REASONING_EFFORT,
  CODEX_SETTINGS_KEY,
  RAW_CHAT_REPO_ID,
  codexUsesAppServer,
  type ChatRecord,
  type ClaudeModelId,
  type ClaudeReasoningEffort,
  type CodexModelId,
  type CodexReasoningEffort,
  type CodexSettings,
  closestReasoningEffort,
  codexReasoningEffortsForModel,
} from '@shared/persistence';
import type { PickedAttachment } from '@shared/ipc';
import type { GitPrInfo } from '@shared/git';
import { subscribeAgentEvents } from '../lib/agentEventBus';
import { ContextGauge } from './ContextGauge';
import { SignInDialog } from './SignInDialog';
import type { Readiness } from '../lib/useReadiness';
import { hotkey } from '../lib/hotkeys';
import { LiveChatBody } from './LiveChatBody';
import { BotChatDialogs, BotChatMenuItems } from './BotChatMenu';
import { MoveChatDialog } from './MoveChatDialog';
import { ManagerDialog } from './ManagerDialog';
import type { AutoContinueMode } from '../lib/useAutoContinue';
import { chatShortName } from '@shared/chatNames';
import { useAppsRunning } from '../lib/useAppsRunning';
import { useSettings } from '../lib/useSettings';
import {
  isRapidReReview,
  RAPID_RE_REVIEW_SETTING,
  toggleRapidReReview,
  type RapidReReviewMap,
} from '@shared/reviews';
import { LinearStateIcon, isPausedState, PAUSED_COLOR } from '../lib/linearIcons';
import { colAccentStyle } from '../lib/repoColor';
import { ReviewAvatar } from './ReviewAvatar';
import { BotAvatar } from './BotAvatar';
import { useTranslation } from '../lib/i18n';
import type { MessageKey, Translator } from '@shared/i18n';
import { engineEnabled, engineMeta, type GameEngineId, type GameEnginesSettings } from '@shared/gameEngine';
import unityEngineIcon from '../assets/engines/unity-white.png';
import unrealEngineIcon from '../assets/engines/unreal-white.png';

/** Build an `rgba(r,g,b,alpha)` from a `#rrggbb` color. Used by chips
 *  to derive their background + border tints from the state's primary
 *  color in one place rather than hand-curating each variant. */
function tintFromHex(hex: string, alpha: number): string {
  const m = /^#?([a-f0-9]{6})$/i.exec(hex);
  if (!m) return `rgba(150,150,150,${alpha})`;
  const num = Number.parseInt(m[1], 16);
  const r = (num >> 16) & 0xff;
  const g = (num >> 8) & 0xff;
  const b = num & 0xff;
  return `rgba(${r},${g},${b},${alpha})`;
}

/** Linear ticket status chip. Color/icon driven by the workflow state
 *  passed in from App's shared `useLinearIssues` poll. Click anywhere
 *  on the chip opens the ticket page; the trailing ↗ icon makes that
 *  affordance obvious without taking a separate click target. */
function TicketChip({ identifier, state, url, t }: {
  identifier: string;
  state: { name: string; type: string; color?: string };
  url: string;
  t: Translator;
}): JSX.Element {
  // Paused/blocked: force the brown PAUSED_COLOR so they stay visually
  // distinct from In Progress even when Linear's workflow palette
  // assigns them similar hues. Other states keep their workflow color.
  const stateColor = isPausedState(state) ? PAUSED_COLOR : (state.color || '#94a3b8');
  return (
    <button
      type="button"
      className="chat-status-chip"
      style={{
        color: stateColor,
        background: tintFromHex(stateColor, 0.12),
        borderColor: tintFromHex(stateColor, 0.45),
      }}
      title={t('chat.ticket.chipTitle', { identifier, state: state.name })}
      onClick={() => window.open(url, '_blank')}
    >
      <LinearStateIcon state={state} size={11} />
      <span>{state.name}</span>
      <i className="fa-solid fa-arrow-up-right-from-square chat-status-chip-ext" aria-hidden />
    </button>
  );
}

/** GitHub PR status chip. Same shape as TicketChip but with PR-state
 *  palette and a fa-code-* icon. */
function PrChip({ pr, t }: { pr: GitPrInfo; t: Translator }): JSX.Element {
  // GitHub PR state palette:
  //   OPEN   → green (active work)
  //   MERGED → purple (committed; what GitHub itself uses)
  //   CLOSED → brown (rejected or abandoned, distinct from merged)
  // Drafts get a muted treatment regardless of state.
  const palette = pr.isDraft
    ? { color: 'var(--fg-2)', bg: 'rgba(150,150,150,0.10)', border: 'rgba(150,150,150,0.35)', icon: 'fa-code-pull-request' }
    : pr.state === 'MERGED'
      ? { color: '#b88aff', bg: 'rgba(184,138,255,0.12)', border: 'rgba(184,138,255,0.45)', icon: 'fa-code-merge' }
      : pr.state === 'CLOSED'
        ? { color: '#c08660', bg: 'rgba(192,134,96,0.12)', border: 'rgba(192,134,96,0.45)', icon: 'fa-circle-xmark' }
        : { color: 'var(--st-done)', bg: 'var(--st-done-bg)', border: 'rgba(63,178,127,0.45)', icon: 'fa-code-pull-request' };
  const labelKey: MessageKey = pr.isDraft
    ? 'chat.pr.stateDraft'
    : pr.state === 'MERGED'
      ? 'chat.pr.stateMerged'
      : pr.state === 'CLOSED'
        ? 'chat.pr.stateClosed'
        : 'chat.pr.stateOpen';
  const label = t(labelKey);
  return (
    <button
      type="button"
      className="chat-status-chip"
      style={{ color: palette.color, background: palette.bg, borderColor: palette.border }}
      title={t('chat.pr.chipTitle', { number: pr.number, label })}
      onClick={() => window.open(pr.url, '_blank')}
    >
      <i className={`fa-solid ${palette.icon}`} aria-hidden />
      <span>{t('chat.pr.chipLabel', { number: pr.number, label })}</span>
      <i className="fa-solid fa-arrow-up-right-from-square chat-status-chip-ext" aria-hidden />
    </button>
  );
}

const MODEL_OPTIONS = [
  ...CLAUDE_MODELS.map((model) => ({
    value: `claude:${model}`,
    label: CLAUDE_MODEL_LABELS[model],
    agent: 'claude' as const,
    claudeModel: model,
    codexModel: undefined,
    reasoningEfforts: CLAUDE_REASONING_EFFORTS as readonly (ClaudeReasoningEffort | CodexReasoningEffort)[],
  })),
  ...CODEX_MODELS.map((model) => ({
    value: `codex:${model}`,
    label: CODEX_MODEL_LABELS[model],
    agent: 'codex' as const,
    claudeModel: undefined,
    codexModel: model,
    reasoningEfforts: codexReasoningEffortsForModel(model) as readonly (ClaudeReasoningEffort | CodexReasoningEffort)[],
  })),
];

const REASONING_LABEL_KEYS: Record<ClaudeReasoningEffort | CodexReasoningEffort, MessageKey> = {
  none: 'chat.reasoning.none',
  low: 'chat.reasoning.low',
  medium: 'chat.reasoning.medium',
  high: 'chat.reasoning.high',
  xhigh: 'chat.reasoning.xhigh',
  max: 'chat.reasoning.max',
  ultra: 'chat.reasoning.ultra',
  ultracode: 'chat.reasoning.ultracode',
};

const STATUS_LABEL_KEYS: Record<string, MessageKey> = {
  run: 'chat.status.running',
  done: 'chat.status.done',
  wait: 'chat.status.needsYou',
  err: 'chat.status.error',
};

interface AgentConfiguration {
  agent: 'claude' | 'codex';
  claudeModel?: ClaudeModelId;
  claudeReasoningEffort?: ClaudeReasoningEffort;
  codexModel?: CodexModelId;
  codexReasoningEffort?: CodexReasoningEffort;
}

interface ChatColumnProps {
  chat: ChatRecord;
  isForeground: boolean;
  isActive: boolean;
  onActivate: () => void;
  onClose: () => void;
  onOpenSettings: () => void;
  /** Fork this chat (App does the work and focuses the fork). */
  onFork?: () => Promise<void> | void;
  onChatUpdated?: () => void;
  /** Rename the chat — the column title is click-to-edit. */
  onRename?: (name: string) => Promise<void> | void;
  /** Open Preferences (optionally jumping to a specific section).
   *  Used by SlotAppButtons to route Unity-not-configured to the
   *  Unity prefs page. */
  onOpenPrefs?: (section?: string) => void;
  /** Live Linear workflow state + url for this chat's ticket, lifted
   *  from App's shared `useLinearIssues` poll. Null when the chat has
   *  no ticket or the issue isn't currently in the user's queue.
   *  Updates on every Linear refresh — that's how the chip on the
   *  runtime strip stays in sync with the Tickets tab. */
  ticket: {
    state: { name: string; type: string; color?: string };
    url: string;
  } | null;
  /** Live PR info for this chat's PR, lifted from App's shared
   *  `usePrStatusByChat` poll. Null until the first poll completes
   *  for chats with a PR; null forever for chats without one. */
  pr: GitPrInfo | null;
  /** The chats this one manages (the Make manager popup), the live chats
   *  it could, and a way to change it. */
  manages?: string[];
  liveChats?: ChatRecord[];
  onSetManages?: (workers: string[]) => void;
  /** Auto-continue (agents/autoContinue.ts): off, forever, or until the
   *  agent says all its work is complete. */
  autoContinue?: AutoContinueMode | null;
  onSetAutoContinue?: (mode: AutoContinueMode | null) => void;
}

export function ChatColumn({
  chat,
  onFork,
  isForeground,
  isActive,
  onActivate,
  onClose,
  onOpenSettings,
  onChatUpdated,
  onRename,
  onOpenPrefs,
  ticket,
  pr,
  manages = [],
  liveChats = [],
  onSetManages,
  autoContinue = null,
  onSetAutoContinue,
}: ChatColumnProps): JSX.Element {
  const { t } = useTranslation();
  const [managing, setManaging] = useState(false);
  // Its workers by their short names — "BARRY", or the whole chat name
  // when it has none.
  const managedNames = manages.map((id) => {
    const c = liveChats.find((x) => x.id === id);
    return c ? chatShortName(c.name) : null;
  }).filter((n): n is string => !!n);
  // Click-to-rename on the column title. Blur is the single commit path
  // (Enter and Escape both blur); Escape flags the edit as cancelled so
  // the blur that follows it doesn't save the draft.
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState('');
  const renameCancelledRef = useRef(false);
  const startRename = (e: MouseEvent): void => {
    e.stopPropagation();
    renameCancelledRef.current = false;
    setDraftName(chat.name);
    setRenaming(true);
  };
  const finishRename = async (): Promise<void> => {
    setRenaming(false);
    if (renameCancelledRef.current) return;
    const name = draftName.replace(/\s+/g, ' ').trim();
    if (!name || name === chat.name) return;
    try {
      await onRename?.(name);
    } catch (err) {
      console.error('chats.rename failed', err);
    }
  };
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [configuringAgent, setConfiguringAgent] = useState(false);
  const [inputHeight, setInputHeight] = useState<number>(36);
  const [attachments, setAttachments] = useState<PickedAttachment[]>([]);
  // A compaction is in flight for this chat — the context gauge spins and
  // its menu item is disabled until the backend reports the outcome.
  // Purely in-memory: the outcome itself arrives as a transcript row.
  const [compacting, setCompacting] = useState(false);
  useEffect(() => {
    setCompacting(false);
    return subscribeAgentEvents((event) => {
      if (event.chatId !== chat.id) return;
      if (event.type === 'compaction') setCompacting(event.phase === 'started');
      else if (event.type === 'session-status' && event.status !== 'running') setCompacting(false);
    });
  }, [chat.id]);
  // Latest `sending` value held in a ref so the memoized send handlers
  // below can early-out without changing identity each render. Without
  // this every keystroke (which flips a draft state, re-rendering
  // ChatColumn) would hand LiveChatBody fresh callback functions and
  // remount the entire transcript above the textarea.
  const sendingRef = useRef(sending);
  sendingRef.current = sending;
  // Auto-scroll-to-bottom is now handled by react-virtuoso inside
  // LiveChatBody (followOutput="smooth"), which respects user scroll
  // position correctly across variable-height items.

  const agent = chat.agent || 'claude';
  // Codex only measures its context window over the app-server connection.
  const { get: getAppSetting, set: setAppSetting } = useSettings();
  const rapidMap = getAppSetting<RapidReReviewMap>(RAPID_RE_REVIEW_SETTING, {});
  const usageReported =
    agent !== 'codex' || codexUsesAppServer(getAppSetting<CodexSettings>(CODEX_SETTINGS_KEY));
  const selectedModelValue = agent === 'codex'
    ? `codex:${chat.codexModel || DEFAULT_CODEX_MODEL}`
    : `claude:${chat.claudeModel || DEFAULT_CLAUDE_MODEL}`;
  const selectedModel = MODEL_OPTIONS.find((m) => m.value === selectedModelValue) ?? MODEL_OPTIONS[0];
  const reasoningEfforts = selectedModel.reasoningEfforts;
  const selectedReasoningEffort = agent === 'codex'
    ? closestReasoningEffort(
      chat.codexReasoningEffort,
      codexReasoningEffortsForModel(chat.codexModel),
      DEFAULT_CODEX_REASONING_EFFORT,
    )
    : closestReasoningEffort(
      chat.claudeReasoningEffort,
      CLAUDE_REASONING_EFFORTS,
      DEFAULT_CLAUDE_REASONING_EFFORT,
    );
  const statusIcon =
    chat.status === 'run'  ? 'fa-circle-play' :
    chat.status === 'done' ? 'fa-circle-check' :
    chat.status === 'wait' ? 'fa-circle-question' :
    chat.status === 'err'  ? 'fa-circle-xmark' :
                              'fa-circle';

  const handleSettings = (e: MouseEvent) => {
    e.stopPropagation();
    onOpenSettings();
  };

  // The ☰ chat menu: the chat's commands (fork, restart with context,
  // compact, the cloud actions) plus the settings sheet for everything
  // else. Anchored under its button; closes on outside click / scroll /
  // Escape like the gauge menu.
  const [menu, setMenu] = useState<{ top: number; right: number } | null>(null);
  // A bot's chat gets the bot's commands instead (BotChatMenu.tsx).
  const isBot = !!chat.host?.botId;
  const [botDialog, setBotDialog] = useState<'edit' | 'kill' | null>(null);
  const [moving, setMoving] = useState(false);
  const botError = (message: string): void => { alert(message); };
  useEffect(() => {
    if (!menu) return;
    const close = (): void => setMenu(null);
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('scroll', close, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('scroll', close, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [menu]);
  const toggleMenu = (e: MouseEvent<HTMLButtonElement>): void => {
    e.stopPropagation();
    if (menu) { setMenu(null); return; }
    const r = e.currentTarget.getBoundingClientRect();
    setMenu({ top: r.bottom + 4, right: Math.max(4, window.innerWidth - r.right) });
  };
  // The cloud session ends only on request: closing the chat detaches,
  // quitting PopBot leaves it working. Reached from the ☰ menu and by
  // right-clicking the Cloud chip.
  const cloudLive = !!chat.cloud?.sessionId && !chat.cloud.ended;
  const shutdownCloud = async (): Promise<void> => {
    const branch = chat.cloud?.branch ?? chat.branch;
    const body = branch
      ? t('chat.cloud.shutdownConfirmBranch', { branch })
      : t('chat.cloud.shutdownConfirm');
    if (!confirm(body)) return;
    await window.popbot.cloud.shutdown(chat.id);
  };
  // Likewise a host session: closing the chat detaches, this ends it.
  const shutdownHost = async (): Promise<void> => {
    if (!chat.host) return;
    if (!confirm(t('chat.host.shutdownConfirm', { host: chat.host.hostName }))) return;
    await window.popbot.hosts.shutdown(chat.id);
  };
  // Clear: the whole history goes, here and in the database, and the
  // agent's conversation with it; the chat itself stays (ipc/clearChat.ts).
  const clearChat = async (): Promise<void> => {
    if (!confirm(t('chat.clear.confirm', { name: chat.name }))) return;
    try {
      await window.popbot.agent.clear(chat.id);
    } catch (err) {
      // eslint-disable-next-line no-alert
      alert(`${t('chat.clear.failed')}:\n\n${(err as Error).message}`);
    }
  };
  const openMenuAt = (el: Element): void => {
    const r = el.getBoundingClientRect();
    setMenu({ top: r.bottom + 4, right: Math.max(4, window.innerWidth - r.right) });
  };
  const restartWithContext = async (): Promise<void> => {
    if (!confirm(t('chatSettings.restartConfirm'))) return;
    try {
      await window.popbot.agent.restartWithContext(chat.id);
      onChatUpdated?.();
    } catch (err) {
      // eslint-disable-next-line no-alert
      alert(`Restart failed:\n\n${(err as Error).message}`);
    }
  };

  const sendText = useCallback(async (text: string, atts?: PickedAttachment[]): Promise<void> => {
    const trimmed = text.trim();
    // Allow attachments-only sends (no typed text). Reject only the
    // empty case where the user has neither typed anything nor
    // attached anything — that's a no-op submit.
    if ((!trimmed && (!atts || atts.length === 0)) || sendingRef.current) return;
    setSending(true);
    try {
      await window.popbot.agent.send({ chatId: chat.id, text: trimmed, attachments: atts });
    } catch (err) {
      console.error('agent.send failed', err);
    } finally {
      setSending(false);
    }
  }, [chat.id]);

  const onQuickReply = useCallback((text: string) => {
    void sendText(text);
  }, [sendText]);

  const send = async (): Promise<void> => {
    // Pass attachments straight through — main reads images and emits
    // proper Anthropic image content blocks (no more inline path
    // references the agent has to Read separately). Non-image files
    // still get their path injected as a text block on the main side.
    const text = draft;
    const atts = attachments;
    setDraft('');
    setAttachments([]);
    await sendText(text, atts);
  };

  // Tiny data-URL previews for image attachments, keyed by attachment id —
  // shown in the composer chips before submit (attach + paste alike).
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const fetchThumbs = useCallback((atts: PickedAttachment[]) => {
    for (const a of atts) {
      if (!a.isImage) continue;
      void window.popbot.files.imageThumbnail(a.path).then((url) => {
        if (url) setPreviews((p) => ({ ...p, [a.id]: url }));
      });
    }
  }, []);

  const pickAttachment = async (kind: 'image' | 'any') => {
    try {
      const picked = await window.popbot.files.pickAttachment(kind);
      if (picked && picked.length > 0) {
        setAttachments((prev) => [...prev, ...picked]);
        fetchThumbs(picked);
      }
    } catch (err) {
      console.error('files.pickAttachment failed', err);
    }
  };

  // Paste an image straight from the clipboard (Windows especially) — save the
  // bytes to a temp file and attach it, with a thumbnail, before submit.
  const onPasteIntoInput = useCallback(
    async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (!item.type.startsWith('image/')) continue;
        e.preventDefault(); // don't also paste a junk filename / nothing
        const file = item.getAsFile();
        if (!file) continue;
        try {
          const buf = await file.arrayBuffer();
          const ext = item.type.split('/')[1] || 'png';
          const att = await window.popbot.files.saveClipboardImage(buf, ext);
          if (att) {
            setAttachments((prev) => [...prev, att]);
            fetchThumbs([att]);
          }
        } catch (err) {
          console.error('paste image failed', err);
        }
      }
    },
    [fetchThumbs],
  );

  const removeAttachment = (id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
    setPreviews((p) => {
      const next = { ...p };
      delete next[id];
      return next;
    });
  };

  const stop = async () => {
    try {
      await window.popbot.agent.stop(chat.id);
    } catch (err) {
      console.error('agent.stop failed', err);
    }
  };

  const compact = async () => {
    try {
      await window.popbot.agent.compact(chat.id);
    } catch (err) {
      console.error('agent.compact failed', err);
    }
  };

  const configureAgent = async (input: {
    agent: 'claude' | 'codex';
    claudeModel?: ClaudeModelId;
    claudeReasoningEffort?: ClaudeReasoningEffort;
    codexModel?: CodexModelId;
    codexReasoningEffort?: CodexReasoningEffort;
  }) => {
    setConfiguringAgent(true);
    try {
      await window.popbot.agent.configure({
        chatId: chat.id,
        ...input,
      });
      onChatUpdated?.();
    } catch (err) {
      console.error('agent.configure failed', err);
    } finally {
      setConfiguringAgent(false);
    }
  };

  const changeModel = (value: string) => {
    const next = MODEL_OPTIONS.find((m) => m.value === value);
    if (!next) return;
    if (next.agent === 'claude') {
      const config = {
        agent: 'claude',
        claudeModel: next.claudeModel,
        claudeReasoningEffort: closestReasoningEffort(
          chat.claudeReasoningEffort,
          CLAUDE_REASONING_EFFORTS,
          DEFAULT_CLAUDE_REASONING_EFFORT,
        ),
      } satisfies AgentConfiguration;
      void configureAgent(config);
      return;
    }
    const config = {
      agent: 'codex',
      codexModel: next.codexModel,
      codexReasoningEffort: closestReasoningEffort(
        chat.codexReasoningEffort,
        codexReasoningEffortsForModel(next.codexModel),
        DEFAULT_CODEX_REASONING_EFFORT,
      ),
    } satisfies AgentConfiguration;
    void configureAgent(config);
  };

  const changeReasoning = (value: ClaudeReasoningEffort | CodexReasoningEffort) => {
    if (agent === 'codex') {
      void configureAgent({
        agent: 'codex',
        codexModel: chat.codexModel || DEFAULT_CODEX_MODEL,
        codexReasoningEffort: value as CodexReasoningEffort,
      });
      return;
    }
    void configureAgent({
      agent: 'claude',
      claudeModel: chat.claudeModel || DEFAULT_CLAUDE_MODEL,
      claudeReasoningEffort: value as ClaudeReasoningEffort,
    });
  };

  const onTextareaKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter') return;
    if (e.shiftKey) return;          // Shift+Enter inserts a newline
    e.preventDefault();
    void send();                     // Enter or ⌘/Ctrl+Enter submits
  };

  const startResizeInput = (e: MouseEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = inputHeight;
    const onMove = (ev: globalThis.MouseEvent) => {
      const next = startH + (startY - ev.clientY);
      setInputHeight(Math.max(36, Math.min(window.innerHeight - 200, next)));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const textareaStyle: CSSProperties = {
    height: inputHeight,
    maxHeight: 'none',
  };

  // Single decide() handler that takes the full PermissionDecision —
  // the permission card emits one of six values (once / this-chat /
  // everywhere × allow / deny). Backend persists the rule when the
  // scope is permanent.
  const decidePermission = useCallback(async (
    permissionId: string,
    decision: 'allow' | 'allow-chat' | 'allow-everywhere' | 'allow-mcp-server' | 'deny' | 'deny-everywhere',
  ) => {
    try {
      await window.popbot.agent.approve({ chatId: chat.id, permissionId, decision });
    } catch (err) {
      console.error('agent.approve failed', err);
    }
  }, [chat.id]);
  const repoTitle = chat.host
    ? (chat.host.repoId
      ? t('chat.host.withRepo', { host: chat.host.hostName, repo: chat.host.repoId })
      : t('chat.host.noRepo', { host: chat.host.hostName }))
    : chat.repoId === RAW_CHAT_REPO_ID
      ? t('chat.repo.none')
      : t('chat.repo.withName', { repoId: chat.repoId });

  return (
    <>
    <div
      className={`col col-status-${chat.status} ${isForeground ? 'foreground' : 'background'} ${isActive ? 'is-active' : ''}`}
      data-screen-label={`Chat · ${chat.name}`}
      onMouseDown={onActivate}
      // Per-column accent → lights up the foreground/active/rail
      // gradients in this chat's repo color via CSS color-mix tints,
      // and ships a perceptual-brightness `--col-accent-fg` so primary
      // buttons + the slot pip stay readable on bright accents. No
      // repoColor falls back to the global apple-blue --acc.
      style={colAccentStyle(chat.repoColor)}
    >
      {isActive && <div className="active-rail" aria-hidden="true" />}
      <div className="col-head">
        <button className="col-close" title={t('chat.col.closeTitle')} onClick={onClose}>
          <i className="fa-solid fa-xmark" />
        </button>
        <span className="col-name" title={chat.name}>
          {/* Repo color blip — same dot used in the chat-list rows
              and thumbnail strip so the three lists are read-equivalent.
              Inherits `--col-accent` from the col element. A review
              chat shows its PR author's avatar instead, as those do. */}
          {chat.host?.botId
            ? <BotAvatar avatar={chat.host.botAvatar} className="col-name-dot" title={chat.name} />
            : chat.prAuthor
              ? <ReviewAvatar author={chat.prAuthor} className="col-name-dot" title={`${chat.prAuthor} · ${repoTitle}`} />
              : <span className="col-name-dot" aria-hidden="true" title={repoTitle} />}
          {renaming ? (
            <input
              className="col-title-input"
              value={draftName}
              autoFocus
              aria-label={t('chat.col.renameTitle')}
              onChange={(e) => setDraftName(e.target.value)}
              onBlur={() => void finishRename()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  e.currentTarget.blur();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  renameCancelledRef.current = true;
                  e.currentTarget.blur();
                }
                e.stopPropagation();
              }}
              onMouseDown={(e) => e.stopPropagation()}
            />
          ) : (
            <span className="col-title" title={t('chat.col.renameTitle')} onClick={startRename}>
              {chat.name}
            </span>
          )}
          {/* Open-in-browser is now exposed as part of the runtime-
              strip ticket/PR chips below — having a second copy here
              was redundant noise. */}
        </span>
        <span className="col-meta">
          <span className={`pill ${chat.status}`} title={t('chat.col.statusTitle', { status: chat.status })}>
            <i className={`fa-solid ${statusIcon}`} style={{ fontSize: 9 }} />
            {t(STATUS_LABEL_KEYS[chat.status] ?? 'chat.status.idle')}
          </span>
          <button
            className="iconbtn"
            style={{ width: 22, height: 22, borderRadius: 4, color: 'var(--fg-2)' }}
            onClick={toggleMenu}
            title={t('chat.col.menuTitle')}
            aria-haspopup="menu"
            aria-expanded={!!menu}
          >
            <i className="fa-solid fa-bars" />
          </button>
        </span>
      </div>
      {menu && (
        <div
          className="chat-menu"
          role="menu"
          style={{ top: menu.top, right: menu.right }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {isBot ? (
            <BotChatMenuItems chat={chat} open={!!menu} onPick={() => setMenu(null)} onDialog={setBotDialog} onError={botError} />
          ) : (
          <>
          {chat.pr != null && (
            <button
              type="button"
              className="chat-menu-item"
              role="menuitem"
              title={t('chatSettings.rapidReReviewDesc')}
              onClick={() => {
                setMenu(null);
                void setAppSetting(
                  RAPID_RE_REVIEW_SETTING,
                  toggleRapidReReview(rapidMap, chat.pr!),
                );
              }}
            >
              <i
                className={`fa-solid ${isRapidReReview(rapidMap, chat.pr) ? 'fa-check' : 'fa-bolt'}`}
                aria-hidden="true"
              />
              {t('chatSettings.rapidReReview')}
            </button>
          )}
          {/* Host chats fork too, onto the same host; a bot's chat does not. */}
          {!chat.cloud && !chat.host?.botId && (
            <button
              type="button"
              className="chat-menu-item"
              role="menuitem"
              // A fork copies the agent's session as it stands; mid-turn
              // that is a half-written transcript.
              disabled={!onFork || chat.status === 'run'}
              title={chat.status === 'run' ? t('chatSettings.forkRunningHint') : undefined}
              onClick={() => { setMenu(null); void onFork?.(); }}
            >
              <i className="fa-solid fa-code-fork" aria-hidden="true" />
              {t('chatSettings.forkButton')}
            </button>
          )}
          {!chat.cloud && !chat.host && (
            <>
              <button
                type="button"
                className="chat-menu-item"
                role="menuitem"
                disabled={chat.status === 'run'}
                title={t('chatSettings.restartTooltip')}
                onClick={() => { setMenu(null); void restartWithContext(); }}
              >
                <i className="fa-solid fa-rotate-right" aria-hidden="true" />
                {t('chatSettings.restartWithContext')}
              </button>
              {/* Claude and Codex both compact on request (Codex's exec
                  connection through a short-lived app-server). */}
              {(agent === 'claude' || agent === 'codex') && (
                <button
                  type="button"
                  className="chat-menu-item"
                  role="menuitem"
                  disabled={chat.status === 'run' || compacting}
                  onClick={() => { setMenu(null); void compact(); }}
                >
                  <i className={`fa-solid ${compacting ? 'fa-spinner fa-spin' : 'fa-compress'}`} aria-hidden="true" />
                  {compacting ? t('chat.context.menu.compacting') : t('chat.context.menu.compact')}
                </button>
              )}
            </>
          )}
          {chat.cloud && (
            <>
              {/* The sandbox pushes to the chat's branch; this brings those
                  commits into the local checkout. Only once there is a branch. */}
              <button
                type="button"
                className="chat-menu-item"
                role="menuitem"
                disabled={!(chat.cloud.branch ?? chat.branch)}
                onClick={() => { setMenu(null); void window.popbot.cloud.pull(chat.id); }}
              >
                <i className="fa-solid fa-cloud-arrow-down" aria-hidden="true" />
                {t('chat.cloud.pull')}
              </button>
              <button
                type="button"
                className="chat-menu-item"
                role="menuitem"
                disabled={!cloudLive}
                title={cloudLive ? undefined : t('chat.cloud.shutdownNone')}
                onClick={() => { setMenu(null); void shutdownCloud(); }}
              >
                <i className="fa-solid fa-power-off" aria-hidden="true" />
                {t('chat.cloud.shutdown')}
              </button>
            </>
          )}
          {onSetAutoContinue && !chat.host?.botId && (
            <>
              {(['forever', 'until-complete'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className="chat-menu-item"
                  role="menuitemradio"
                  aria-checked={autoContinue === mode}
                  title={t(mode === 'forever' ? 'chat.autoContinue.foreverTooltip' : 'chat.autoContinue.untilTooltip')}
                  onClick={() => { setMenu(null); onSetAutoContinue(autoContinue === mode ? null : mode); }}
                >
                  <i className={`fa-solid ${autoContinue === mode ? 'fa-check' : mode === 'forever' ? 'fa-infinity' : 'fa-flag-checkered'}`} aria-hidden="true" />
                  {t(mode === 'forever' ? 'chat.autoContinue.forever' : 'chat.autoContinue.until')}
                </button>
              ))}
            </>
          )}
          {onSetManages && (
            <button
              type="button"
              className="chat-menu-item"
              role="menuitem"
              title={t('chat.manager.menuTooltip')}
              onClick={() => { setMenu(null); setManaging(true); }}
            >
              <i className="fa-solid fa-sitemap" aria-hidden="true" />
              {t('chat.manager.menu')}
            </button>
          )}
          {!chat.cloud && (
            <button
              type="button"
              className="chat-menu-item"
              role="menuitem"
              disabled={chat.status === 'run'}
              title={chat.status === 'run' ? t('chat.move.runningHint') : t('chat.move.menuTooltip')}
              onClick={() => { setMenu(null); setMoving(true); }}
            >
              <i className="fa-solid fa-truck-arrow-right" aria-hidden="true" />
              {t('chat.move.menu')}
            </button>
          )}
          {chat.host && (
            <button
              type="button"
              className="chat-menu-item"
              role="menuitem"
              onClick={() => { setMenu(null); void shutdownHost(); }}
            >
              <i className="fa-solid fa-power-off" aria-hidden="true" />
              {t('chat.host.shutdown')}
            </button>
          )}
          <button
            type="button"
            className="chat-menu-item"
            role="menuitem"
            title={t('chat.clear.menuTooltip')}
            onClick={() => { setMenu(null); void clearChat(); }}
          >
            <i className="fa-solid fa-eraser" aria-hidden="true" />
            {t('chat.clear.menu')}
          </button>
          <div className="chat-menu-sep" />
          <button
            type="button"
            className="chat-menu-item"
            role="menuitem"
            onClick={(e) => { setMenu(null); handleSettings(e); }}
          >
            <i className="fa-solid fa-gear" aria-hidden="true" />
            {t('chat.col.settingsTitle')}
          </button>
          </>
          )}
        </div>
      )}
      {isBot && <BotChatDialogs chat={chat} dialog={botDialog} onClose={() => setBotDialog(null)} onError={botError} />}
      {moving && <MoveChatDialog chat={chat} onClose={() => setMoving(false)} />}
      {managing && onSetManages && (
        <ManagerDialog
          chat={chat}
          candidates={liveChats.filter((c) => c.id !== chat.id && !c.host?.botId)}
          selected={manages}
          onChange={onSetManages}
          onClose={() => setManaging(false)}
        />
      )}
      <div className="runtime-strip">
        <SlotAppButtons worktreePath={chat.worktreePath ?? null} chatId={chat.id} onOpenPrefs={onOpenPrefs} />
        {/* Both chips render side-by-side when applicable so the user
            can jump to either Linear or GitHub from the chat header. */}
        {ticket && chat.ticket && (
          <TicketChip identifier={chat.ticket} state={ticket.state} url={ticket.url} t={t} />
        )}
        {pr ? (
          <PrChip pr={pr} t={t} />
        ) : chat.pr && chat.prUrl ? (
          <button
            type="button"
            className="chat-status-chip"
            title={t('chat.pr.chipTitle', { number: chat.pr, label: '' })}
            onClick={() => window.open(chat.prUrl!, '_blank')}
          >
            <i className="fa-solid fa-code-pull-request" aria-hidden />
            <span>PR #{chat.pr}</span>
            <i className="fa-solid fa-arrow-up-right-from-square chat-status-chip-ext" aria-hidden />
          </button>
        ) : null}
      </div>
      <div className="col-body">
        <div className="col-branch-strip">
          {chat.slotId != null && (
            <span
              className="slot-pip occupied slot-pip-wide"
              title={t('chat.slot.workspaceTitle', { slotId: chat.slotId, repoId: chat.repoId })}
            >
              {/* Compose `${prefix}-${slotId}` from the live repo
                  record (joined into ChatRecord). Reading from the
                  stored `worktreePath` basename was unreliable for
                  chats whose path was set under an earlier-buggy
                  resolver — they'd show `slot-N` even when the repo
                  was later configured with prefix `ops`. */}
              {chat.repoSlotPrefix
                ? `${chat.repoSlotPrefix}-${chat.slotId}`
                : (chat.worktreePath?.split(/[/\\]/).pop() ?? t('chat.slot.fallback', { slotId: chat.slotId }))}
            </span>
          )}
          {/* Ephemeral chats have no slot id — they get an outline-style
              pill labelled with the worktree's folder name (the slug
              we picked at create time) so the user can still see at a
              glance which workspace this chat owns. Same repo color as
              the slot pip, but rendered as an outline to make the mode
              difference immediately readable. */}
          {/* A host chat's slot: the host's pool, in the host colour. */}
          {chat.host?.slotId != null && (
            <span
              className="slot-pip occupied slot-pip-wide"
              style={{ background: '#6fb1c9', color: '#08161a' }}
              title={t('chat.host.slotTitle', { slot: chat.host.slotId, repo: chat.host.repoId ?? '', host: chat.host.hostName })}
            >
              {`${chat.host.slotPrefix ?? chat.host.repoId ?? 'slot'}-${chat.host.slotId}`}
            </span>
          )}
          {chat.slotId == null && chat.worktreePath && chat.repoMode === 'ephemeral' && (
            <span
              className="slot-pip slot-pip-wide slot-pip-outline"
              style={chat.repoColor ? { color: chat.repoColor, borderColor: chat.repoColor } : undefined}
              title={t('chat.slot.worktreeTitle', { worktreePath: chat.worktreePath })}
            >
              {chat.worktreePath.split(/[/\\]/).pop()}
            </span>
          )}
          {chat.branch && (
            <span
              className="col-branch"
              title={t(
                chat.repoScm === 'perforce' ? 'chat.branch.title.perforce' : 'chat.branch.title',
                { branch: chat.branch },
              )}
            >
              <i className="fa-solid fa-code-branch col-branch-icon" />
              <span className="col-branch-name mono">{chat.branch}</span>
            </span>
          )}
          <span className="col-branch-meta">
            {chat.type === 'lite' ? t('chat.type.lite') : t('chat.type.clientTest')}
            {chat.ticket ? ` · ${chat.ticket}` : ''}
            {chat.pr ? (
              <>
                {' · '}
                {/* Straight to the review. The PrChip above links too, but
                    only once detectPr has resolved — this is always here
                    the moment the chat knows its PR number. */}
                {pr?.url || chat.prUrl ? (
                  <button
                    type="button"
                    className="col-branch-prlink"
                    title={t('chat.pr.chipTitle', { number: chat.pr, label: '' })}
                    onClick={() => window.open(pr?.url ?? chat.prUrl!, '_blank')}
                  >
                    PR #{chat.pr}
                    <i className="fa-solid fa-arrow-up-right-from-square pill-ext" aria-hidden />
                  </button>
                ) : `PR #${chat.pr}`}
              </>
            ) : ''}
          </span>
        </div>
        <LiveChatBody
          chatId={chat.id}
          remoteHost={chat.host?.hostName ?? null}
          chatStatus={chat.status}
          onQuickReply={onQuickReply}
          onDecidePermission={decidePermission}
        />
      </div>
      <div
        className="col-foot-resize"
        onMouseDown={startResizeInput}
        title={t('chat.input.resizeTitle')}
        role="separator"
        aria-orientation="horizontal"
      />
      <div className="col-foot">
        <div className={`input-wrap ${isActive ? 'active' : ''}`}>
          {attachments.length > 0 && (
            <div className="attachment-chips">
              {attachments.map((a) => (
                <span key={a.id} className="attachment-chip" title={a.path}>
                  {previews[a.id] ? (
                    <img className="attachment-chip-thumb" src={previews[a.id]} alt={a.name} />
                  ) : (
                    <i className={`fa-solid ${a.isImage ? 'fa-image' : 'fa-paperclip'}`} />
                  )}
                  <span className="attachment-chip-name">{a.name}</span>
                  <button
                    className="attachment-chip-x"
                    onClick={() => removeAttachment(a.id)}
                    title={t('chat.attachment.removeTitle')}
                  >
                    <i className="fa-solid fa-xmark" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <textarea
            placeholder={
              chat.cloud
                ? chat.cloud.sessionId && !chat.cloud.ended
                  ? t('chat.input.placeholderCloud')
                  : t('chat.input.placeholderCloudFirst')
                : isActive
                  ? chat.status === 'run'
                    ? t('chat.input.placeholderRunning')
                    : t('chat.input.placeholderIdle')
                  : t('chat.input.placeholderInactive')
            }
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onTextareaKey}
            onPaste={(e) => void onPasteIntoInput(e)}
            style={textareaStyle}
          />
          <div className="input-row">
            <button
              className="iconbtn"
              title={t('chat.input.attachImage')}
              onClick={() => void pickAttachment('image')}
            >
              <i className="fa-solid fa-image" />
            </button>
            <button
              className="iconbtn"
              title={t('chat.input.attachFile')}
              onClick={() => void pickAttachment('any')}
            >
              <i className="fa-solid fa-paperclip" />
            </button>
            <select
              className={`agent-select ${agent}`}
              title={t('chat.input.model')}
              aria-label={t('chat.input.model')}
              value={selectedModelValue}
              disabled={configuringAgent || chat.status === 'run'}
              onChange={(e) => changeModel(e.currentTarget.value)}
            >
              {/* A cloud chat is Claude in an Anthropic sandbox: no Codex. */}
              {MODEL_OPTIONS.filter((m) => !chat.cloud || m.agent === 'claude').map((m) => (
                <option key={m.value} value={m.value}>{m.label}</option>
              ))}
            </select>
            <select
              className={`reasoning-select ${agent}`}
              title={t('chat.input.effort')}
              aria-label={t('chat.input.effort')}
              value={selectedReasoningEffort}
              disabled={configuringAgent || chat.status === 'run'}
              onChange={(e) => changeReasoning(
                e.currentTarget.value as ClaudeReasoningEffort | CodexReasoningEffort,
              )}
            >
              {reasoningEfforts.map((effort) => (
                <option key={effort} value={effort}>{t(REASONING_LABEL_KEYS[effort])}</option>
              ))}
            </select>
            {/* Cloud chats only: the chip says so beside the agent and
                opens the settings, where the session is shown. Outlined
                until the first message has started a session. */}
            {chat.cloud && (
              <button
                type="button"
                className={`cloud-chip${cloudLive ? '' : ' pending'}`}
                title={chat.cloud.sessionId ? t('chat.cloud.chipTitle') : t('chat.cloud.chipPendingTitle')}
                onClick={(e) => handleSettings(e)}
                // Right-click: the chat menu, with its cloud actions, at the chip.
                onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); openMenuAt(e.currentTarget); }}
              >
                <i className="fa-solid fa-cloud" aria-hidden /> {t('chat.cloud.chip')}
              </button>
            )}
            {/* Host chats: the chip names the host and opens the settings.
                Outlined until the first message has started a session. */}
            {chat.host && (
              <button
                type="button"
                className={`host-chip${chat.host.cwd ? '' : ' pending'}`}
                title={chat.host.cwd
                  ? t('chat.host.chipTitle', { host: chat.host.hostName })
                  : t('chat.host.chipPendingTitle', { host: chat.host.hostName })}
                onClick={(e) => handleSettings(e)}
                onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); openMenuAt(e.currentTarget); }}
              >
                <i className="fa-solid fa-server" aria-hidden /> <span>{chat.host.hostName}</span>
              </button>
            )}
            {!chat.cloud && (chat.agent === 'claude' || chat.agent === 'codex') &&
              <HostAccountPicker hostId={chat.host?.hostId} name={chat.host?.hostName ?? 'This computer'} agent={chat.agent} />}
            {/* Auto-continue is on: an icon says which (the name is in the
                tooltip — a labelled chip was too wide); a click turns it off. */}
            {autoContinue && onSetAutoContinue && (() => {
              const label = `${t(autoContinue === 'forever' ? 'chat.autoContinue.chipForever' : 'chat.autoContinue.chipUntil')} — ${t('chat.autoContinue.chipTitle')}`;
              return (
                <button
                  type="button"
                  className={`autocontinue-chip ${autoContinue}`}
                  title={label}
                  aria-label={label}
                  onClick={() => onSetAutoContinue(null)}
                >
                  <i className={`fa-solid ${autoContinue === 'forever' ? 'fa-infinity' : 'fa-flag-checkered'}`} aria-hidden />
                </button>
              );
            })()}
            {/* A manager: hover names its workers; a click changes them. */}
            {managedNames.length > 0 && (
              <button
                type="button"
                className="manager-chip"
                title={t('chat.manager.chipTitle', { names: managedNames.join(', ') })}
                onClick={() => setManaging(true)}
              >
                <i className="fa-solid fa-sitemap" aria-hidden /> <span>{managedNames.length}</span>
              </button>
            )}
            <span className="spacer" />
            <ContextGauge
              used={chat.tokensUsed}
              budget={chat.tokensBudget}
              agent={agent}
              reported={usageReported}
              compacting={compacting}
              running={chat.status === 'run'}
              onCompact={() => void compact()}
            />
            {chat.status === 'run' ? (
              <button className="btn danger sm" title={t('chat.input.stopTitle')} onClick={stop}>
                <i className="fa-solid fa-stop" /> {t('chat.input.stop')}
              </button>
            ) : (
              <button
                className="btn primary sm"
                onClick={() => void send()}
                disabled={sending || !draft.trim()}
              >
                {t('common.send')} <span className="kbd">↵</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
    </>
  );
}

/** Per-slot launcher row: terminal, editor, then a "Run editor" button for
 *  each ENABLED game engine (Unity/Unreal/Custom). Buttons are gray +
 *  disabled when the chat has no worktree (e.g. ad-hoc Slack chats); colored
 *  + clickable otherwise. */
// Git client deliberately omitted for now: GitHub Desktop doesn't
// support worktrees, so launching it would point at the parent repo
// instead of the slot. Re-add once we have a worktree-friendly client.
type AppButtonKind = 'terminal' | 'editor' | GameEngineId;
interface AppButtonDef {
  kind: AppButtonKind;
  /** Exactly one of fa / img / emoji identifies the glyph. */
  fa?: string;
  img?: string;
  emoji?: string;
  /** i18n key (terminal/editor) or literal engine label (Unity/Unreal/…). */
  labelKey?: MessageKey;
  label?: string;
  color: string;
}

const STATIC_APP_BUTTONS: AppButtonDef[] = [
  { kind: 'terminal', fa: 'fa-solid fa-terminal', labelKey: 'chat.app.terminal', color: '#7fb676' },
  { kind: 'editor',   fa: 'fa-solid fa-code',     labelKey: 'chat.app.editor',   color: '#4f8bff' },
];

/** Chat-bar glyph per engine: Unity/Unreal use their logo (white on the dark
 *  bar), Custom uses the yellow-box emoji. */
const ENGINE_GLYPH: Record<GameEngineId, { img?: string; emoji?: string }> = {
  unity: { img: unityEngineIcon },
  unreal: { img: unrealEngineIcon },
  custom: { emoji: '📦' },
};

function SlotAppButtons({
  worktreePath,
  chatId,
  onOpenPrefs,
}: {
  worktreePath: string | null;
  chatId?: string;
  onOpenPrefs?: (section?: string) => void;
}): JSX.Element {
  const { t } = useTranslation();
  const { get } = useSettings();
  const enabled = !!worktreePath;
  const running = useAppsRunning();
  // Main reports running state by slot basename (e.g. 'slot-3') so
  // we don't have to worry about per-app path conventions in the
  // renderer (the engine's project-subpath setting, etc.).
  const slotName = worktreePath ? worktreePath.split(/[/\\]/).pop() ?? '' : '';

  // Detect the engine THIS chat's worktree belongs to (Unity vs Unreal — the
  // worktree either IS the project or HAS one in a child folder). The chat bar
  // shows that one engine's Run button + icon, so an Unreal project never shows
  // the Unity logo. Custom (no project marker) is the catch-all when nothing is
  // detected and the user has enabled it.
  // undefined = detection not yet run; null = checked, no engine found. The
  // distinction avoids briefly showing the Custom button (the !detected branch)
  // for a Unity/Unreal project before detection resolves.
  const [detected, setDetected] = useState<GameEngineId | null | undefined>(undefined);
  useEffect(() => {
    if (!worktreePath) { setDetected(null); return; }
    setDetected(undefined);
    let alive = true;
    void window.popbot.engines.detect(worktreePath).then((id) => { if (alive) setDetected(id); });
    return () => { alive = false; };
  }, [worktreePath]);

  const engines = (get<{ engines?: GameEnginesSettings }>('apps', {}) ?? {}).engines;
  let engineForChat: GameEngineId | null = null;
  if (detected && engineEnabled(engines?.[detected], detected)) engineForChat = detected;
  else if (detected === null && engineEnabled(engines?.custom, 'custom')) engineForChat = 'custom';

  const buttons: AppButtonDef[] = [
    ...STATIC_APP_BUTTONS,
    ...(engineForChat
      ? [{
          kind: engineForChat,
          ...ENGINE_GLYPH[engineForChat],
          label: engineMeta(engineForChat).label,
          color: engineMeta(engineForChat).color,
        } satisfies AppButtonDef]
      : []),
  ];

  const open = async (kind: AppButtonKind) => {
    if (!worktreePath) return;
    const res = await window.popbot.apps.open(kind, worktreePath, chatId);
    if (!res.ok) {
      // An unconfigured engine deep-links to Preferences → Integrations
      // instead of nagging with an alert.
      if ('reason' in res && res.reason === 'not-configured' && onOpenPrefs) {
        onOpenPrefs('integ');
        return;
      }
      // eslint-disable-next-line no-alert
      alert(`Couldn't launch ${kind}:\n\n${res.error}`);
    }
  };
  const openAll = () => {
    if (!worktreePath) return;
    buttons.forEach((b) => void open(b.kind));
  };
  return (
    <div
      className="slot-apps"
      onContextMenu={(e) => {
        // Right-click anywhere in the row → "Open all" for now.
        // Future: show a real context menu (close all, etc.).
        e.preventDefault();
        openAll();
      }}
    >
      {buttons.map((b) => {
        const isRunning = !!slotName && running[b.kind].has(slotName);
        const label = b.labelKey ? t(b.labelKey) : b.label ?? '';
        return (
          <button
            key={b.kind}
            className={`slot-app-btn ${isRunning ? 'running' : ''}`}
            disabled={!enabled}
            onClick={() => open(b.kind)}
            title={
              isRunning
                ? t('chat.app.runningTitle', { label })
                : enabled
                  ? `${label} — ${worktreePath}`
                  : t('chat.app.noSlotTitle', { label })
            }
            style={enabled ? { color: b.color } : undefined}
          >
            {b.img ? (
              <img src={b.img} alt="" className="slot-app-img" />
            ) : b.emoji ? (
              <span className="slot-app-emoji">{b.emoji}</span>
            ) : (
              <i className={b.fa} />
            )}
          </button>
        );
      })}
    </div>
  );
}

interface EmptyColumnProps {
  /** When omitted, no close button renders (used for the always-on starting page). */
  onClose?: () => void;
  /** Start a new chat (the BaseBranchDialog handles repo / branch /
   *  workspace-mode choices). */
  onNewChat: () => void;
  /** Jump into Preferences (optionally at a specific section) for setup. */
  onOpenPrefs?: (section?: string) => void;
  /** Shared readiness state (agents + repo) from the parent, so the
   *  checklist here and the gating of the central + stay in sync. */
  readiness: Readiness;
}

/** One line in the readiness checklist: a status dot + label, and an
 *  optional call-to-action when the item still needs setup. */
function ReadyRow({
  state,
  label,
  detail,
  action,
  okText = 'Ready',
}: {
  state: 'ok' | 'missing' | 'optional';
  label: string;
  detail?: string;
  action?: { text: string; onClick: () => void; icon?: string };
  /** Confirmation shown in the right column when the item is active
   *  (no setup action) — keeps that column from sitting empty. */
  okText?: string;
}): JSX.Element {
  const icon =
    state === 'ok' ? 'fa-circle-check'
      : state === 'optional' ? 'fa-circle-minus'
        : 'fa-circle-exclamation';
  const color =
    state === 'ok' ? 'var(--ok, #46c878)'
      : state === 'optional' ? 'var(--fg-3)'
        : 'var(--warn, #e6b04a)';
  return (
    <div className="ready-row">
      <i className={`fa-solid ${icon}`} style={{ color, width: 16, textAlign: 'center', flex: '0 0 auto' }} />
      <span className="ready-label">{label}</span>
      {detail && <span className="ready-detail">{detail}</span>}
      <div className="ready-right">
        {action ? (
          <button className="btn primary sm ready-action" onClick={action.onClick}>
            {action.icon && <i className={`fa-solid ${action.icon}`} />} {action.text}
          </button>
        ) : (
          <span className="ready-ok"><i className="fa-solid fa-check" /> {okText}</span>
        )}
      </div>
    </div>
  );
}

/**
 * Modal that explains the agent capability and points the user to the
 * VENDOR's official install instructions. We deliberately don't repeat
 * Anthropic's / OpenAI's install commands here — they change, and we
 * don't want to be the reason someone installs the CLI incorrectly. We
 * just describe the 1-2-3 flow and link out to the source of truth.
 */
function InstallHelpDialog({
  provider,
  installed = false,
  onSignIn,
  onClose,
}: {
  provider: 'claude' | 'codex';
  /** The CLI is already on PATH: the sign-in step can be done from here. */
  installed?: boolean;
  onSignIn?: () => void;
  onClose: () => void;
}): JSX.Element {
  const { t } = useTranslation();
  const info = provider === 'claude'
    ? {
        title: t('chat.install.claudeTitle'),
        cli: 'Claude Code CLI',
        vendor: 'Anthropic',
        intro: t('chat.install.claudeIntro'),
        docsUrl: 'https://docs.claude.com/en/docs/claude-code/setup',
        signin: t('chat.install.claudeSignin'),
      }
    : {
        title: t('chat.install.codexTitle'),
        cli: 'Codex CLI',
        vendor: 'OpenAI',
        intro: t('chat.install.codexIntro'),
        docsUrl: 'https://developers.openai.com/codex/cli/',
        signin: t('chat.install.codexSignin'),
      };
  const steps: Array<{ title: string; desc: string; cta?: { text: string; onClick: () => void } }> = [
    {
      title: t('chat.install.stepInstall', { cli: info.cli }),
      desc: t('chat.install.stepInstallDesc', { vendor: info.vendor }),
      cta: { text: t('chat.install.openGuide', { vendor: info.vendor }), onClick: () => window.open(info.docsUrl, '_blank') },
    },
    {
      title: t('chat.install.stepSignin'),
      desc: info.signin,
      ...(installed && onSignIn
        ? { cta: { text: t('auth.signIn.button'), onClick: onSignIn } }
        : {}),
    },
    { title: t('chat.install.stepRestart'), desc: t('chat.install.stepRestartDesc') },
  ];
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="modal" data-screen-label={`Modal · install-${provider}`}>
        <div className="modal-head">
          <h2>{info.title}</h2>
        </div>
        <div className="modal-body">
          <p className="install-intro">{info.intro}</p>
          <ol className="install-steps">
            {steps.map((s, i) => (
              <li key={i} className="install-step">
                <span className="install-step-num">{i + 1}</span>
                <div className="install-step-body">
                  <div className="install-step-title">{s.title}</div>
                  <div className="install-step-desc">{s.desc}</div>
                  {s.cta && (
                    <button className="btn primary sm" onClick={s.cta.onClick}>
                      <i className="fa-solid fa-arrow-up-right-from-square" /> {s.cta.text}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </div>
        <div className="modal-foot">
          <button className="btn primary" onClick={onClose}>{t('common.gotIt')}</button>
        </div>
      </div>
    </>
  );
}

/**
 * The agents + repository readiness checklist. Shared by the empty-chat
 * pane and the "finish setup" gate modal so both surfaces stay in sync.
 * Owns its own install-help dialog.
 */
export function ReadinessChecklist({
  readiness: r,
  onOpenPrefs,
}: {
  readiness: Readiness;
  onOpenPrefs?: (section?: string) => void;
}): JSX.Element {
  const { t } = useTranslation();
  const [installHelp, setInstallHelp] = useState<'claude' | 'codex' | null>(null);
  const [signIn, setSignIn] = useState<'claude' | 'codex' | null>(null);
  const claudeOk = r.backends?.claude.ok ?? false;
  const codexOk = r.backends?.codex.ok ?? false;
  // Installed but signed out is its own state: the fix is a click away,
  // not an install guide.
  const claudeSignedOut = claudeOk && r.backends?.claude.auth === 'signed-out';
  const codexSignedOut = codexOk && r.backends?.codex.auth === 'signed-out';
  const signInAction = (provider: 'claude' | 'codex') => ({
    text: t('auth.signIn.button'),
    icon: 'fa-right-to-bracket',
    onClick: () => setSignIn(provider),
  });
  return (
    <>
      <div className="ready-card">
        <div className="ready-card-head">
          <span>{r.loading ? t('chat.ready.checking') : r.ready ? t('chat.ready.ready') : t('chat.ready.finish')}</span>
          <button
            className="ready-recheck"
            title={t('chat.ready.recheckTitle')}
            onClick={() => r.refresh()}
            disabled={r.loading}
          >
            <i className={`fa-solid fa-arrows-rotate${r.loading ? ' fa-spin' : ''}`} />
          </button>
        </div>
        <ReadyRow
          state={claudeSignedOut ? 'missing' : claudeOk ? 'ok' : 'missing'}
          label={t('chat.ready.claudeLabel')}
          detail={claudeSignedOut
            ? t('chat.ready.signedOut')
            : claudeOk
              ? (r.backends?.claude.version?.replace(/\s*\(.*\)$/, '') ?? '')
              : t('chat.ready.notFound')}
          okText={t('chat.ready.online')}
          action={claudeSignedOut ? signInAction('claude') : claudeOk ? undefined : {
            text: t('chat.ready.howToInstall'),
            onClick: () => setInstallHelp('claude'),
          }}
        />
        <ReadyRow
          state={codexSignedOut ? 'optional' : codexOk ? 'ok' : 'optional'}
          label={t('chat.ready.codexLabel')}
          detail={codexSignedOut
            ? t('chat.ready.signedOut')
            : codexOk
              ? (r.backends?.codex.version?.replace(/\s*\(.*\)$/, '') ?? '')
              : t('chat.ready.optional')}
          okText={t('chat.ready.online')}
          action={codexSignedOut ? signInAction('codex') : codexOk ? undefined : {
            text: t('chat.ready.howToInstall'),
            onClick: () => setInstallHelp('codex'),
          }}
        />
        <ReadyRow
          state={r.hasRepo ? 'ok' : 'missing'}
          label={t('chat.ready.repoLabel')}
          detail={r.hasRepo
            ? (r.repoCount > 1 ? t('chat.ready.repoCount', { count: r.repoCount }) : (r.repoName ?? ''))
            : t('common.none')}
          okText={t('chat.ready.ok')}
          action={r.hasRepo ? undefined : {
            text: t('chat.ready.addRepo'),
            icon: 'fa-code-fork',
            onClick: () => onOpenPrefs?.('repos'),
          }}
        />
      </div>
      {installHelp && (
        <InstallHelpDialog
          provider={installHelp}
          installed={installHelp === 'claude' ? claudeOk : codexOk}
          onSignIn={() => { setInstallHelp(null); setSignIn(installHelp); }}
          onClose={() => setInstallHelp(null)}
        />
      )}
      {signIn && (
        <SignInDialog provider={signIn} onClose={() => { setSignIn(null); r.refresh(); }} />
      )}
    </>
  );
}

/**
 * Tiny acknowledgement shown when the user tries to start a chat (via
 * the +, a shortcut, a ticket, a PR, …) before setup is complete. It
 * deliberately does NOT reproduce the checklist — that already lives in
 * the center pane; this just keeps the button from feeling broken and
 * points the user there.
 */
export function ReadinessGateModal({
  readiness,
  onClose,
}: {
  readiness: Readiness;
  onClose: () => void;
}): JSX.Element {
  const { t } = useTranslation();
  const missing = !readiness.hasAgent && !readiness.hasRepo
    ? t('chat.gate.missingBoth')
    : !readiness.hasAgent
      ? t('chat.gate.missingAgent')
      : t('chat.gate.missingRepo');
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="modal" data-screen-label="Modal · finish-setup">
        <div className="modal-head">
          <h2>{t('chat.gate.title')}</h2>
        </div>
        <div className="modal-body">
          {t('chat.gate.body', { missing })}
        </div>
        <div className="modal-foot">
          <button className="btn primary" onClick={onClose}>{t('common.gotIt')}</button>
        </div>
      </div>
    </>
  );
}

export function EmptyColumn({
  onClose,
  onNewChat,
  onOpenPrefs,
  readiness: r,
}: EmptyColumnProps): JSX.Element {
  const { t } = useTranslation();
  // Block chat creation until a repo + at least one agent are ready.
  // While the probe is in-flight, don't disable (avoid a flash of the
  // disabled state on a machine that's actually set up).
  const blocked = !r.loading && !r.ready;
  const gateReason = !r.hasAgent
    ? t('chat.empty.gateNoAgent')
    : !r.hasRepo
      ? t('chat.empty.gateNoRepo')
      : undefined;

  return (
    <div className="col" data-screen-label="Chat · Empty">
      <div className="col-head">
        {onClose && (
          <button className="col-close" title={t('chat.empty.closeTitle')} onClick={onClose}>×</button>
        )}
        <span className="col-name" style={{ color: 'var(--fg-2)' }}>{t('chat.empty.newChat')}</span>
      </div>
      <div className="col-empty">
        <h3>{t('chat.empty.heading')}</h3>
        <p>{t('chat.empty.subtext')}</p>

        {/* Once the required pieces (an AI provider + a repo) are ready,
            the setup checklist disappears — just show the create buttons.
            Until then, show the checklist (with a re-check button) and a
            guidance line instead of dead create buttons. */}
        {!blocked ? (
          <>
            <div className="options">
              <button className="btn primary" onClick={onNewChat}>{t('chat.empty.newChatBtn')}</button>
            </div>
            <div style={{ fontSize: 10.5, color: 'var(--fg-3)', marginTop: 12, lineHeight: 1.6 }}>
              <span className="kbd">{hotkey('T')}</span> {t('chat.empty.hintNewChat')} · <span className="kbd">{hotkey('T', { shift: true })}</span> {t('chat.empty.hintFromClipboard')} ·{' '}
              <span className="kbd">{hotkey('K')}</span> {t('chat.empty.hintPalette')}
            </div>
          </>
        ) : (
          <>
            <ReadinessChecklist readiness={r} onOpenPrefs={onOpenPrefs} />
            {blocked && (
              <div style={{ fontSize: 12, color: 'var(--warn, #e6b04a)', marginTop: 4 }}>
                {t('chat.empty.useButtons', { gateReason: gateReason ?? '' })}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
