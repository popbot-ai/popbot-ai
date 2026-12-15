import { app } from 'electron';
import { FTS_CONVERSATION_ONLY_SQL, FTS_MIGRATION_SQL } from './fts';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';

let _db: Database.Database | null = null;

const SCHEMA = [
  // v1 — initial schema
  `
  CREATE TABLE IF NOT EXISTS chats (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    ticket TEXT,
    pr INTEGER,
    branch TEXT,
    type TEXT NOT NULL DEFAULT 'lite',
    mode TEXT NOT NULL DEFAULT 'interactive',
    agent TEXT NOT NULL DEFAULT 'claude',
    status TEXT NOT NULL DEFAULT 'idle',
    snippet TEXT NOT NULL DEFAULT '',
    tokens_used INTEGER NOT NULL DEFAULT 0,
    tokens_budget INTEGER NOT NULL DEFAULT 1000000,
    created_at INTEGER NOT NULL,
    last_active_at INTEGER NOT NULL,
    closed_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_chats_open ON chats(closed_at, last_active_at DESC);

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    kind TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_messages_chat ON messages(chat_id, created_at);
  `,
  // v2 — soft delete: chats.deleted_at (nullable). Hidden from all lists
  //      and search; messages preserved so the chat can be restored.
  `
  ALTER TABLE chats ADD COLUMN deleted_at INTEGER;
  CREATE INDEX IF NOT EXISTS idx_chats_deleted ON chats(deleted_at);
  `,
  // v3 — settings: key/value store for app preferences (Linear API key,
  //      GitHub token, UI prefs, …). Values are JSON-encoded strings so
  //      we don't need columns per setting.
  `
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  `,
  // v4 — workspace slot allocation. Each chat optionally holds an
  //      integer slot from a fixed pool sized in Preferences. Free slots
  //      are computed by querying open chats with slot_id NOT NULL.
  `
  ALTER TABLE chats ADD COLUMN slot_id INTEGER;
  CREATE INDEX IF NOT EXISTS idx_chats_slot ON chats(slot_id);
  `,
  // v5 — git worktree path. Records the absolute path of the worktree
  //      we created for this chat so we can clean it up on close even
  //      if the user later moves their worktrees directory.
  `
  ALTER TABLE chats ADD COLUMN worktree_path TEXT;
  `,
  // v6 — Claude SDK session UUID. Captured from the SDK's first
  //      message; passed back as `resume` so the model retains
  //      conversation history across chat reopens.
  `
  ALTER TABLE chats ADD COLUMN session_id TEXT;
  `,
  // v7 — generic notifications. Anything in the app can call
  //      `notify(...)` and it gets a row here + a toast + a bell-icon
  //      update. `kind` is the category (drives icon/grouping); `goto`
  //      is the JSON-encoded click action (external URL, internal
  //      kind+targetId for navigate+pulse, or none). `dedup_key` is
  //      what we de-dup against in a rolling time window.
  `
  CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    priority TEXT NOT NULL DEFAULT 'normal',
    title TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    goto TEXT NOT NULL DEFAULT '{"type":"none"}',
    dedup_key TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    read_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_notifications_unread
    ON notifications(read_at, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_notifications_dedup
    ON notifications(dedup_key, created_at DESC);
  `,
  // v8 — richer notification schema (urgency tiers, actor, multiple
  //      actions, source label, subtitle/summary). priority/detail/goto
  //      from v7 stay in place for backward-compat reads of old rows;
  //      writes use the new columns.
  `
  ALTER TABLE notifications ADD COLUMN urgency TEXT NOT NULL DEFAULT 'med';
  ALTER TABLE notifications ADD COLUMN source TEXT NOT NULL DEFAULT '';
  ALTER TABLE notifications ADD COLUMN subtitle TEXT NOT NULL DEFAULT '';
  ALTER TABLE notifications ADD COLUMN summary TEXT NOT NULL DEFAULT '';
  ALTER TABLE notifications ADD COLUMN actor TEXT;
  ALTER TABLE notifications ADD COLUMN actions TEXT NOT NULL DEFAULT '[]';
  `,
  // v9 — Claude SDK SessionStore backing table. The SDK calls
  //      append(key, entries) during a turn and load(key) on resume;
  //      we treat each entry as an opaque JSON blob (the SDK owns
  //      the schema). Idempotency is keyed on entry.uuid where the
  //      SDK supplies one (most entries do). Order within a session
  //      is preserved via the monotonic `seq` column, assigned in
  //      append() under transaction. With this table populated, the
  //      ~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl files
  //      are no longer load-bearing for context resume.
  //
  //      Columns:
  //        project_key — caller-defined SDK scope (default = sanitized
  //                      cwd; the SDK key for partitioning sessions).
  //        session_id  — SDK session UUID.
  //        subpath     — '' for the main transcript; non-empty for
  //                      subagent transcripts ('subagents/agent-…').
  //        seq         — monotonic insertion order within a session.
  //        uuid        — entry's stable id when the SDK supplies one;
  //                      NULL for entries without (titles, tags, mode
  //                      markers per the SDK spec).
  //        payload     — JSON blob, exactly what the SDK handed us.
  //        created_at  — wall clock at insertion (debugging only).
  `
  CREATE TABLE IF NOT EXISTS sdk_session_entries (
    project_key TEXT NOT NULL,
    session_id TEXT NOT NULL,
    subpath TEXT NOT NULL DEFAULT '',
    seq INTEGER NOT NULL,
    uuid TEXT,
    payload TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  -- Ordered load: SELECT … ORDER BY seq.
  CREATE INDEX IF NOT EXISTS idx_sdk_session_entries_load
    ON sdk_session_entries(project_key, session_id, subpath, seq);
  -- Idempotent upsert keyed on entry uuid (where present). The
  -- partial-index WHERE clause lets multiple NULL-uuid rows coexist
  -- (which is what the SDK spec wants for non-deduplicable entries).
  CREATE UNIQUE INDEX IF NOT EXISTS idx_sdk_session_entries_uuid
    ON sdk_session_entries(project_key, session_id, subpath, uuid)
    WHERE uuid IS NOT NULL;
  `,
  // v10 — per-chat permission rules. JSON-encoded array of
  //       PermissionRule objects (`{tool, action}`). Auto-resolves
  //       matching `canUseTool` prompts in this chat without user
  //       interaction. Global rules live separately in `settings`
  //       under key `permissions.rules`.
  `
  ALTER TABLE chats ADD COLUMN permission_rules TEXT NOT NULL DEFAULT '[]';
  `,
  // v11 — one-time rewrite of `chats.worktree_path` to the new
  //       multi-repo folder layout. Old: `<home>/popbot/worktrees/slot-N`.
  //       New: `<home>/popbot/workspaces/autorpg/slot-N`. The slot
  //       segment is preserved verbatim — only the parent path
  //       changes. Idempotent: rows already on the new shape are left
  //       alone; null/empty rows untouched.
  //
  //       Going forward, chat creation writes the new shape directly
  //       (the path defaults in readGitSettings already use the new
  //       layout). This migration exists to bring an existing install
  //       across the move once.
  `
  UPDATE chats
     SET worktree_path =
           REPLACE(
             worktree_path,
             '/popbot/worktrees/',
             '/popbot/workspaces/autorpg/'
           )
   WHERE worktree_path LIKE '%/popbot/worktrees/%';
  `,
  // v12 — companion migration to v11: rewrite the SDK session-store
  //       project_key column to match the new on-disk layout. The
  //       SDK's project_key is the cwd with `/` replaced by `-`, so
  //       moving worktrees from `<home>/popbot/worktrees/slot-N` to
  //       `<home>/popbot/workspaces/autorpg/slot-N` changes the
  //       project_key from `…-popbot-worktrees-slot-N` to
  //       `…-popbot-workspaces-autorpg-slot-N`. Without this rewrite,
  //       sessionStore.load() returns null after a folder move and
  //       chats resume into fresh, empty sessions.
  //
  //       Idempotent: rows already on the new key shape are left
  //       alone; new installs find nothing matching.
  `
  UPDATE sdk_session_entries
     SET project_key =
           REPLACE(
             project_key,
             '-popbot-worktrees-',
             '-popbot-workspaces-autorpg-'
           )
   WHERE project_key LIKE '%-popbot-worktrees-%';
  `,
  // v13 — multi-repo foundation. Introduces a `repos` table that
  //       owns the per-repo configuration previously stored loose in
  //       settings.git + settings.slots:
  //         - repo_path       absolute path to the source clone
  //         - color           slot-pill background, distinguishes
  //                           multi-repo installs at a glance
  //         - slot_prefix     folder + parking-branch prefix
  //                           (`slot-1`, or e.g. `autorpg-1`)
  //         - default_base    new-chat base branch
  //         - slot_count      how many slots this repo can run in
  //                           parallel (previously `settings.slots.maxCount`,
  //                           but globalizing that doesn't make sense
  //                           once a user has multiple repos)
  //
  //       Chats gain a `repo_id` reference (string match — SQLite
  //       doesn't enforce the FK without a separate constraint,
  //       which keeps existing rows valid even before code starts
  //       writing the field).
  //
  //       Existing chats are backfilled to repo_id='autorpg' so they
  //       resolve against the seeded default. New chats will write a
  //       real repo_id at create time once that wiring lands.
  `
  CREATE TABLE IF NOT EXISTS repos (
    id            TEXT PRIMARY KEY,
    repo_path     TEXT NOT NULL,
    color         TEXT NOT NULL DEFAULT '#6b7cff',
    slot_prefix   TEXT NOT NULL DEFAULT 'slot',
    default_base  TEXT NOT NULL DEFAULT 'develop',
    slot_count    INTEGER NOT NULL DEFAULT 4,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL
  );
  ALTER TABLE chats ADD COLUMN repo_id TEXT NOT NULL DEFAULT 'app';
  CREATE INDEX IF NOT EXISTS idx_chats_repo ON chats(repo_id, closed_at, deleted_at);
  `,
  // v14 — chat-keyed session storage. The bug: SDK session entries
  //       were keyed by `project_key` (a sanitized cwd), which makes
  //       a chat's history depend on the slot it happens to be
  //       running in. Slot reuse, reassignment, or path migration
  //       all stranded sessions because `project_key` changed but
  //       `chat.id` didn't.
  //
  //       Fix: add a `chat_id` column and switch our store to key on
  //       it. `project_key` stays around for back-compat (and for
  //       legacy entries that didn't have a chat row to attribute
  //       to) but our `load()` and `discoverSessionId` queries
  //       prefer `chat_id` when set.
  //
  //       Backfill: associate existing rows with chats via the
  //       `chats.session_id` index — rows whose `session_id` matches
  //       a current pinned chat.session_id get tagged. Rows whose
  //       session_id is orphaned (no chat references them anymore)
  //       are left with NULL chat_id; they're effectively dead weight
  //       a future cleanup can sweep, but the migration doesn't
  //       destroy them in case the user wants to mine them later.
  //
  //       Going forward, every append also writes chat_id derived
  //       from chats.session_id at write time (see sqliteSessionStore).
  `
  ALTER TABLE sdk_session_entries ADD COLUMN chat_id TEXT;
  UPDATE sdk_session_entries
     SET chat_id = (
       SELECT chats.id FROM chats
        WHERE chats.session_id = sdk_session_entries.session_id
        LIMIT 1
     )
   WHERE chat_id IS NULL;
  CREATE INDEX IF NOT EXISTS idx_sdk_session_entries_chat
    ON sdk_session_entries(chat_id, session_id, subpath, seq);
  `,
  // v15 — per-repo worktree mode. A repo is either 'slots' (current
  //       behavior — pre-allocated pool of N parking-branch worktrees,
  //       chats borrow a slot) or 'ephemeral' (no pool, no parking
  //       branches; each open chat gets its own short-lived worktree
  //       named after its ticket/PR/id, removed on close).
  //
  //       Existing rows default to 'slots' so nothing changes for
  //       installs that haven't opted into ephemeral mode.
  `
  ALTER TABLE repos ADD COLUMN mode TEXT NOT NULL DEFAULT 'slots';
  `,
  // v16 — Codex backend state. Claude and Codex have different native
  //       resume handles, so keep Codex's thread id separate from the
  //       Claude SDK session_id. The raw event cache is intentionally
  //       PopBot-owned: Codex still resumes from ~/.codex/sessions,
  //       but we keep a durable copy of the streamed events for
  //       transcript safety, diagnostics, and restart-with-context
  //       recovery if Codex's own session store goes missing.
  `
  ALTER TABLE chats ADD COLUMN codex_thread_id TEXT;
  ALTER TABLE chats ADD COLUMN codex_model TEXT NOT NULL DEFAULT 'gpt-5.5';
  ALTER TABLE chats ADD COLUMN codex_reasoning_effort TEXT NOT NULL DEFAULT 'medium';

  CREATE TABLE IF NOT EXISTS codex_thread_events (
    chat_id    TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    thread_id  TEXT NOT NULL,
    seq        INTEGER NOT NULL,
    event_type TEXT NOT NULL,
    payload    TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (chat_id, thread_id, seq)
  );
  CREATE INDEX IF NOT EXISTS idx_codex_thread_events_thread
    ON codex_thread_events(thread_id, seq);
  `,
  // v17 — Claude model + effort state. Codex already persisted its
  //       selected model and reasoning effort; Claude now does the
  //       same so the two providers can keep independent settings
  //       when a chat switches back and forth.
  `
  ALTER TABLE chats ADD COLUMN claude_model TEXT NOT NULL DEFAULT 'claude-opus-4-8';
  ALTER TABLE chats ADD COLUMN claude_reasoning_effort TEXT NOT NULL DEFAULT 'high';
  `,
  // v18 — multi-SCM repos. `scm` records which source-control provider
  //       backs a repo (git | perforce | lore); existing rows default to
  //       'git'. `p4_config` is a nullable JSON blob holding the Perforce
  //       provider's per-repo settings (P4PORT/P4USER/depot path/shado
  //       base name/base changelist) — JSON rather than flat columns so
  //       the provider-specific shape can evolve without a migration.
  //       Only populated when scm = 'perforce'.
  `
  ALTER TABLE repos ADD COLUMN scm TEXT NOT NULL DEFAULT 'git';
  ALTER TABLE repos ADD COLUMN p4_config TEXT;
  `,
  // v19 — cross-slot continuity for Perforce chats. A pending changelist is
  //       per-slot (each slot is its own p4 client), so the chat's work is
  //       carried across reopen-on-a-different-slot as a server-side SHELF.
  //       `p4_shelf_cl` tracks that shelved changelist while the chat is closed;
  //       reopen unshelves it into a fresh CL on the new slot. Null for git.
  `
  ALTER TABLE chats ADD COLUMN p4_shelf_cl INTEGER;
  `,
  // v20 — provider-specific transcript synchronization watermarks.
  //
  // Claude and Codex keep independent native conversations, while PopBot's
  // SQLite messages table is the shared, provider-neutral transcript. When a
  // chat switches providers, the provider being switched TO must receive the
  // turns that happened while the other provider was active. These timestamps
  // record the newest SQLite message each native conversation has absorbed.
  //
  // Migration policy: the currently selected provider is assumed to own the
  // existing native context, so it starts caught up at last_active_at. The
  // inactive provider starts at zero and receives a one-time full transcript
  // bridge the next time it is selected. This avoids duplicating history in
  // the active provider while repairing continuity on the first switch.
  `
  ALTER TABLE chats ADD COLUMN claude_context_at INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE chats ADD COLUMN codex_context_at INTEGER NOT NULL DEFAULT 0;
  UPDATE chats
     SET claude_context_at = CASE WHEN agent = 'claude' THEN last_active_at ELSE 0 END,
         codex_context_at = CASE WHEN agent = 'codex' THEN last_active_at ELSE 0 END;
  `,
  // v21 — canonical review URL. Code-review creation already knows this URL;
  // persisting it makes the PR chip immediate and independent of `gh` polling.
  `
  ALTER TABLE chats ADD COLUMN pr_url TEXT;
  `,
  // v22 — user-arranged chat order (thumbnail strip + columns). Seeded
  // from created_at so existing chats keep their left-to-right order; a
  // new chat appends (MAX+1), a reopened one leads (MIN-1), and a
  // drag-and-drop renumbers the open set.
  `
  ALTER TABLE chats ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;
  UPDATE chats SET sort_order = created_at;
  `,
  // v23 — cloud chats. JSON {provider, sessionId, url, startedAt} for a
  // chat that drives a Claude Code cloud session; NULL for every other
  // chat. See CloudChatInfo in shared/persistence.
  `
  ALTER TABLE chats ADD COLUMN cloud TEXT;
  `,
  // v24 — full-text search over message text (FTS5, trigram), kept
  // current by triggers and backfilled here. See fts.ts.
  FTS_MIGRATION_SQL,
  // v25 — the PR author of a review chat, whose avatar marks the chat
  // in the thumbnail strip and chat list. NULL for every other chat.
  `
  ALTER TABLE chats ADD COLUMN pr_author TEXT;
  `,
  // v26 — hosts: other boxes running popbot-host that chats can run on
  // (Preferences ▸ Hosts), and which host a chat runs on: JSON
  // {hostId, hostName, repoId, branch, baseBranch, cwd, lastSeq}, NULL
  // for a chat that runs here. See HostRecord / HostChatInfo in
  // shared/persistence.
  `
  CREATE TABLE IF NOT EXISTS hosts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    token TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  ALTER TABLE chats ADD COLUMN host TEXT;
  `,
  // v27 — GPT-6.1 Sol replaces GPT-5.6 Sol. Chats on any earlier Sol move
  // to it (normalizeCodexModel already reads them that way; this makes
  // the stored rows and saved defaults say so too), and the `none`
  // reasoning level, which no model in the Codex 0.160 catalog accepts,
  // becomes `low`.
  `
  UPDATE chats SET codex_model = 'gpt-6.1-sol'
    WHERE codex_model GLOB 'gpt-*-sol' AND codex_model <> 'gpt-6.1-sol';
  UPDATE chats SET codex_reasoning_effort = 'low'
    WHERE codex_reasoning_effort IN ('none', 'minimal');
  UPDATE settings SET value = replace(replace(value, '"gpt-5.6-sol"', '"gpt-6.1-sol"'), '"gpt-6-sol"', '"gpt-6.1-sol"')
    WHERE value LIKE '%gpt-5.6-sol%' OR value LIKE '%gpt-6-sol%';
  `,
  // v28 — agent mailboxes: what one chat's agent sends another, and the
  // replies, kept here and read with the popbot tools — never put into a
  // conversation (src/main/mailbox/). deleted_at: deleted by its reader.
  `
  CREATE TABLE IF NOT EXISTS mailbox (
    id TEXT PRIMARY KEY,
    to_chat_id TEXT NOT NULL,
    from_chat_id TEXT,
    from_name TEXT NOT NULL,
    summary TEXT NOT NULL,
    body TEXT,
    reply_to TEXT,
    created_at INTEGER NOT NULL,
    read_at INTEGER,
    deleted_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_mailbox_to ON mailbox(to_chat_id, deleted_at, read_at);
  `,
  // v29 — indexes for queries that read whole tables on the main thread.
  // Each chat's last user prompt (lastUserMessageAtByChat, on every
  // review-list refresh) read every message row for its role: 8–10 s
  // against a 20 GB database. And the SDK session store looks sessions up
  // by session_id alone — on every transcript append and every resume —
  // which no index began with. And priming a session from a long chat
  // (textTurnsSince) walked every row of it to find the text ones.
  `
  CREATE INDEX IF NOT EXISTS idx_messages_user_at ON messages(chat_id, created_at) WHERE role = 'user';
  CREATE INDEX IF NOT EXISTS idx_messages_text_turns ON messages(chat_id, created_at, updated_at)
    WHERE kind = 'text' AND role IN ('user', 'agent');
  CREATE INDEX IF NOT EXISTS idx_sdk_session_entries_session ON sdk_session_entries(session_id, subpath, seq);
  `,
  // v30 — chats stop growing without bound (janitor.ts): search indexes
  // the conversation, not tool output, and a chat's tool output older
  // than its newest rows is trimmed. trimmed_before: how far that has got.
  `
  ${FTS_CONVERSATION_ONLY_SQL}
  ALTER TABLE chats ADD COLUMN trimmed_before INTEGER NOT NULL DEFAULT 0;
  `,
  // v31 — Anthropic's current line-up: Opus 5.5, Sonnet 5.5, Haiku 5.5,
  // Fable 5.2. Chats on an earlier version of a line move to its current
  // model (normalizeClaudeModel already reads them that way; this makes
  // the stored rows and the saved new-chat choice say so too). The cloud
  // agent cache is left alone: its entries are agents made for a given
  // model, and the new models get agents of their own on first use.
  `
  UPDATE chats SET claude_model = CASE
      WHEN claude_model GLOB 'claude-opus-*' THEN 'claude-opus-5-5'
      WHEN claude_model GLOB 'claude-sonnet-*' THEN 'claude-sonnet-5-5'
      WHEN claude_model GLOB 'claude-haiku-*' THEN 'claude-haiku-5-5'
      WHEN claude_model GLOB 'claude-fable-*' THEN 'claude-fable-5-2'
      ELSE claude_model END
    WHERE claude_model NOT IN ('claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2');
  UPDATE settings SET value = json_set(value, '$.claudeModel', CASE
      WHEN json_extract(value, '$.claudeModel') GLOB 'claude-opus-*' THEN 'claude-opus-5-5'
      WHEN json_extract(value, '$.claudeModel') GLOB 'claude-sonnet-*' THEN 'claude-sonnet-5-5'
      WHEN json_extract(value, '$.claudeModel') GLOB 'claude-haiku-*' THEN 'claude-haiku-5-5'
      WHEN json_extract(value, '$.claudeModel') GLOB 'claude-fable-*' THEN 'claude-fable-5-2'
      ELSE json_extract(value, '$.claudeModel') END)
    WHERE key = 'chatCreate.lastAgentConfig' AND json_valid(value)
      AND json_extract(value, '$.claudeModel') IS NOT NULL
      AND json_extract(value, '$.claudeModel') NOT IN ('claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2');
  `,
  // v32 — the current Codex line-up: GPT-6.2 Sol (and on the fast tier),
  // GPT-6.1 Terra, GPT-6 Luna, GPT-6.2 Astra. Chats on an earlier version
  // of a line move to its current model (normalizeCodexModel already reads
  // them that way); saved choices that name an old id say the new one.
  `
  UPDATE chats SET codex_model = CASE
      WHEN codex_model GLOB 'gpt-*-sol-fast' THEN 'gpt-6.2-sol-fast'
      WHEN codex_model GLOB 'gpt-*-sol' THEN 'gpt-6.2-sol'
      WHEN codex_model GLOB 'gpt-*-terra' OR codex_model = 'gpt-5.5' THEN 'gpt-6.1-terra'
      WHEN codex_model GLOB 'gpt-*-luna' THEN 'gpt-6-luna'
      WHEN codex_model GLOB 'gpt-*-astra' THEN 'gpt-6.2-astra'
      ELSE codex_model END
    WHERE codex_model NOT IN ('gpt-6.2-sol', 'gpt-6.2-sol-fast', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-6.2-astra');
  UPDATE settings SET value =
      replace(replace(replace(replace(replace(replace(replace(replace(value,
        '"gpt-6.1-sol-fast"', '"gpt-6.2-sol-fast"'),
        '"gpt-6.1-sol"', '"gpt-6.2-sol"'),
        '"gpt-6-sol"', '"gpt-6.2-sol"'),
        '"gpt-5.6-sol"', '"gpt-6.2-sol"'),
        '"gpt-5.6-terra"', '"gpt-6.1-terra"'),
        '"gpt-5.5"', '"gpt-6.1-terra"'),
        '"gpt-5.6-luna"', '"gpt-6-luna"'),
        '"gpt-6-astra"', '"gpt-6.2-astra"')
    WHERE value LIKE '%"gpt-%';
  `,

  // v33 — upgrade existing Astra selections while keeping Astra opt-in.
  `
  UPDATE chats SET codex_model = 'gpt-6.3-astra'
    WHERE codex_model IN ('gpt-6-astra', 'gpt-6.1-astra', 'gpt-6.2-astra');
  UPDATE settings SET value =
      replace(replace(replace(value,
        '"gpt-6-astra"', '"gpt-6.3-astra"'),
        '"gpt-6.1-astra"', '"gpt-6.3-astra"'),
        '"gpt-6.2-astra"', '"gpt-6.3-astra"')
    WHERE value LIKE '%"gpt-%-astra"%';
  `,
];

export function initDb(): Database.Database {
  if (_db) return _db;

  const userDataDir = app.getPath('userData');
  mkdirSync(userDataDir, { recursive: true });
  const dbPath = join(userDataDir, 'popbot.db');

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  migrate(db);
  _db = db;
  return db;
}

/** Bring a database's schema up to date (or to `upTo`, for tests). */
export function migrate(db: Database.Database, upTo: number = SCHEMA.length): void {
  const currentVersion = (db.pragma('user_version', { simple: true }) as number) ?? 0;
  for (let v = currentVersion; v < upTo; v++) {
    // Each migration is atomic: if a statement fails partway, roll the whole
    // step back so user_version never advances over a half-applied schema
    // (which would wedge the next startup with "duplicate column" etc.).
    db.exec('BEGIN');
    try {
      db.exec(SCHEMA[v]);
      db.pragma(`user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

export function db(): Database.Database {
  if (!_db) throw new Error('DB not initialized — call initDb() at app startup');
  return _db;
}

/** True only between initDb() and closeDb(). Background event handlers
 *  (e.g. SDK messages arriving after disposeAll on quit) check this so
 *  they can skip work instead of throwing into the void. */
export function isDbOpen(): boolean {
  return _db !== null;
}

export function closeDb(): void {
  if (_db) {
    _db.close();
    _db = null;
  }
}
