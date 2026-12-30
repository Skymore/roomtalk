export const POSTGRES_SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS rooms (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL,
    last_activity_at TIMESTAMPTZ NOT NULL,
    creator_id TEXT NOT NULL,
    password_hash TEXT,
    posting_schedule JSONB,
    type TEXT NOT NULL DEFAULT 'chat' CHECK (type IN ('chat', 'codeAgent')),
    sandbox_id TEXT,
    sandbox_status TEXT CHECK (sandbox_status IS NULL OR sandbox_status IN ('none', 'creating', 'ready', 'expired', 'error')),
    sandbox_updated_at TIMESTAMPTZ,
    sandbox_artifact_version TEXT,
    sandbox_code_agent_source_ref TEXT,
    code_agent_session_id TEXT,
    code_agent_status TEXT CHECK (code_agent_status IS NULL OR code_agent_status IN ('idle', 'running', 'error'))
  )`,
  `ALTER TABLE rooms ADD COLUMN IF NOT EXISTS password_hash TEXT`,
  `ALTER TABLE rooms ADD COLUMN IF NOT EXISTS posting_schedule JSONB`,
  `ALTER TABLE rooms ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ`,
  `CREATE OR REPLACE FUNCTION stamp_room_updated_at_monotonically()
  RETURNS TRIGGER AS $$
  BEGIN
    IF TG_OP = 'INSERT' THEN
      NEW.updated_at := clock_timestamp();
    ELSE
      NEW.updated_at := GREATEST(
        clock_timestamp(),
        COALESCE(OLD.updated_at, OLD.created_at) + INTERVAL '1 microsecond'
      );
    END IF;
    RETURN NEW;
  END;
  $$ LANGUAGE plpgsql`,
  `DROP TRIGGER IF EXISTS rooms_monotonic_updated_at ON rooms`,
  `CREATE TRIGGER rooms_monotonic_updated_at
    BEFORE INSERT OR UPDATE ON rooms
    FOR EACH ROW EXECUTE FUNCTION stamp_room_updated_at_monotonically()`,
  `ALTER TABLE rooms ADD COLUMN IF NOT EXISTS type TEXT NOT NULL DEFAULT 'chat'`,
  `ALTER TABLE rooms ADD COLUMN IF NOT EXISTS sandbox_id TEXT`,
  `ALTER TABLE rooms ADD COLUMN IF NOT EXISTS sandbox_status TEXT`,
  `ALTER TABLE rooms ADD COLUMN IF NOT EXISTS sandbox_updated_at TIMESTAMPTZ`,
  `ALTER TABLE rooms ADD COLUMN IF NOT EXISTS sandbox_artifact_version TEXT`,
  `ALTER TABLE rooms ADD COLUMN IF NOT EXISTS sandbox_code_agent_source_ref TEXT`,
  `ALTER TABLE rooms ADD COLUMN IF NOT EXISTS code_agent_session_id TEXT`,
  `ALTER TABLE rooms ADD COLUMN IF NOT EXISTS code_agent_status TEXT`,
  `ALTER TABLE rooms ADD COLUMN IF NOT EXISTS code_agent_access TEXT`,
  `ALTER TABLE rooms DROP CONSTRAINT IF EXISTS rooms_code_agent_access_check`,
  `ALTER TABLE rooms ADD CONSTRAINT rooms_code_agent_access_check
    CHECK (code_agent_access IS NULL OR code_agent_access IN ('owner', 'admin', 'member'))`,
  `ALTER TABLE rooms ADD COLUMN IF NOT EXISTS code_agent_mode TEXT`,
  `ALTER TABLE rooms DROP CONSTRAINT IF EXISTS rooms_code_agent_mode_check`,
  `ALTER TABLE rooms ADD CONSTRAINT rooms_code_agent_mode_check
    CHECK (code_agent_mode IS NULL OR code_agent_mode IN ('plan', 'acceptEdits', 'edit', 'approveForMe', 'fullAccess'))`,
  `ALTER TABLE rooms ADD COLUMN IF NOT EXISTS code_agent_backend TEXT`,
  `ALTER TABLE rooms DROP CONSTRAINT IF EXISTS rooms_code_agent_backend_check`,
  `ALTER TABLE rooms ADD CONSTRAINT rooms_code_agent_backend_check
    CHECK (code_agent_backend IS NULL OR code_agent_backend IN ('code-agent', 'codex', 'codex-app-server'))`,
  `ALTER TABLE rooms DROP CONSTRAINT IF EXISTS rooms_type_check`,
  `ALTER TABLE rooms ADD CONSTRAINT rooms_type_check
    CHECK (type IN ('chat', 'codeAgent'))`,
  `ALTER TABLE rooms DROP CONSTRAINT IF EXISTS rooms_sandbox_status_check`,
  `ALTER TABLE rooms ADD CONSTRAINT rooms_sandbox_status_check
    CHECK (sandbox_status IS NULL OR sandbox_status IN ('none', 'creating', 'ready', 'expired', 'error'))`,
  `ALTER TABLE rooms DROP CONSTRAINT IF EXISTS rooms_code_agent_status_check`,
  `ALTER TABLE rooms ADD CONSTRAINT rooms_code_agent_status_check
    CHECK (code_agent_status IS NULL OR code_agent_status IN ('idle', 'running', 'error'))`,
  `CREATE INDEX IF NOT EXISTS idx_rooms_creator_activity
    ON rooms (creator_id, last_activity_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_rooms_code_agent_recovery
    ON rooms (type, sandbox_status, code_agent_status)`,
  `CREATE TABLE IF NOT EXISTS room_members (
    room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    client_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (room_id, client_id)
  )`,
  `ALTER TABLE room_members DROP CONSTRAINT IF EXISTS room_members_role_check`,
  `ALTER TABLE room_members ADD CONSTRAINT room_members_role_check
    CHECK (role IN ('owner', 'admin', 'member'))`,
  `CREATE INDEX IF NOT EXISTS idx_room_members_client_joined
    ON room_members (client_id, joined_at DESC)`,
  `CREATE TABLE IF NOT EXISTS room_saves (
    room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    client_id TEXT NOT NULL,
    saved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (room_id, client_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_room_saves_client_saved
    ON room_saves (client_id, saved_at DESC)`,
  `CREATE TABLE IF NOT EXISTS room_messages (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    client_id TEXT NOT NULL,
    client_message_id TEXT,
    client_batch_id TEXT,
    client_batch_index INTEGER,
    content TEXT NOT NULL,
    timestamp TIMESTAMPTZ NOT NULL,
    message_type TEXT NOT NULL CHECK (message_type IN ('text', 'ai', 'media', 'sticker', 'tool_call', 'tool_result', 'sandbox_status')),
    username TEXT,
    avatar JSONB,
    mime_type TEXT,
    status TEXT CHECK (status IS NULL OR status IN ('streaming', 'complete', 'error')),
    turn_id TEXT,
    model_step_id TEXT,
    model_step_sequence INTEGER,
    tool_call_id TEXT,
    tool_name TEXT,
    tool_args JSONB,
    tool_output_preview TEXT,
    exit_code INTEGER,
    is_error BOOLEAN,
    ai_model JSONB,
    usage JSONB,
    cost JSONB,
    reply_to JSONB,
    ui_payload JSONB,
    ai_stream_owner_id TEXT,
    ai_stream_fence BIGINT NOT NULL DEFAULT 0,
    code_agent_image_message_ids JSONB,
    updated_at TIMESTAMPTZ,
    position INTEGER NOT NULL
  )`,
  `ALTER TABLE room_messages ADD COLUMN IF NOT EXISTS reply_to JSONB`,
  `ALTER TABLE room_messages ADD COLUMN IF NOT EXISTS ui_payload JSONB`,
  `ALTER TABLE room_messages ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ`,
  `ALTER TABLE room_messages ADD COLUMN IF NOT EXISTS ai_stream_owner_id TEXT`,
  `ALTER TABLE room_messages ADD COLUMN IF NOT EXISTS ai_stream_fence BIGINT NOT NULL DEFAULT 0`,
  `ALTER TABLE room_messages ADD COLUMN IF NOT EXISTS turn_id TEXT`,
  `ALTER TABLE room_messages ADD COLUMN IF NOT EXISTS model_step_id TEXT`,
  `ALTER TABLE room_messages ADD COLUMN IF NOT EXISTS model_step_sequence INTEGER`,
  `ALTER TABLE room_messages ADD COLUMN IF NOT EXISTS tool_call_id TEXT`,
  `ALTER TABLE room_messages ADD COLUMN IF NOT EXISTS tool_name TEXT`,
  `ALTER TABLE room_messages ADD COLUMN IF NOT EXISTS tool_args JSONB`,
  `ALTER TABLE room_messages ADD COLUMN IF NOT EXISTS tool_output_preview TEXT`,
  `ALTER TABLE room_messages ADD COLUMN IF NOT EXISTS exit_code INTEGER`,
  `ALTER TABLE room_messages ADD COLUMN IF NOT EXISTS is_error BOOLEAN`,
  `ALTER TABLE room_messages ADD COLUMN IF NOT EXISTS code_agent_mode TEXT`,
  `ALTER TABLE room_messages ADD COLUMN IF NOT EXISTS code_agent_queued_input JSONB`,
  `ALTER TABLE room_messages ADD COLUMN IF NOT EXISTS code_agent_image_message_ids JSONB`,
  `CREATE INDEX IF NOT EXISTS idx_room_messages_code_agent_queue
    ON room_messages (room_id, position)
    WHERE code_agent_queued_input->>'state' = 'queued'`,
  `ALTER TABLE room_messages ADD COLUMN IF NOT EXISTS client_message_id TEXT`,
  `ALTER TABLE room_messages ADD COLUMN IF NOT EXISTS client_batch_id TEXT`,
  `ALTER TABLE room_messages ADD COLUMN IF NOT EXISTS client_batch_index INTEGER`,
  // Legacy media rows can predate the unified 'media' message type. Normalize
  // them after dropping older checks so the narrower constraint is startup-safe.
  `ALTER TABLE room_messages DROP CONSTRAINT IF EXISTS room_messages_message_type_check`,
  `UPDATE room_messages
    SET message_type = 'media'
    WHERE message_type IN ('image', 'voice', 'audio', 'video')`,
  `ALTER TABLE room_messages ADD CONSTRAINT room_messages_message_type_check
    CHECK (message_type IN ('text', 'ai', 'media', 'sticker', 'tool_call', 'tool_result', 'sandbox_status'))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_room_messages_room_position
    ON room_messages (room_id, position)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_room_messages_client_message_id
    ON room_messages (room_id, client_id, client_message_id)
    WHERE client_message_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_room_messages_client_batch
    ON room_messages (room_id, client_id, client_batch_id, client_batch_index)
    WHERE client_batch_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_room_messages_room_timestamp
    ON room_messages (room_id, timestamp)`,
  `CREATE INDEX IF NOT EXISTS idx_room_messages_type_tool_call
    ON room_messages (message_type, room_id, tool_call_id)`,
  `CREATE INDEX IF NOT EXISTS idx_room_messages_turn_model_step
    ON room_messages (room_id, turn_id, model_step_sequence)`,
  `CREATE TABLE IF NOT EXISTS room_agent_turns (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('running', 'complete', 'error', 'cancelled')),
    started_at TIMESTAMPTZ NOT NULL,
    completed_at TIMESTAMPTZ,
    final_message_id TEXT REFERENCES room_messages(id) ON DELETE SET NULL,
    backend TEXT NOT NULL CHECK (backend IN ('code-agent', 'codex', 'codex-app-server')),
    assistant_name TEXT NOT NULL,
    phase TEXT,
    phase_message TEXT,
    last_heartbeat_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL
  )`,
  `ALTER TABLE room_agent_turns ADD COLUMN IF NOT EXISTS phase TEXT`,
  `ALTER TABLE room_agent_turns ADD COLUMN IF NOT EXISTS phase_message TEXT`,
  `ALTER TABLE room_agent_turns ADD COLUMN IF NOT EXISTS last_heartbeat_at TIMESTAMPTZ`,
  `ALTER TABLE room_agent_turns DROP CONSTRAINT IF EXISTS room_agent_turns_phase_check`,
  `ALTER TABLE room_agent_turns ADD CONSTRAINT room_agent_turns_phase_check
    CHECK (phase IS NULL OR phase IN ('preparing_context', 'preparing_sandbox', 'starting_agent', 'running', 'waiting_approval', 'completing'))`,
  `CREATE INDEX IF NOT EXISTS idx_room_agent_turns_room_started
    ON room_agent_turns (room_id, started_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_room_agent_turns_status_updated
    ON room_agent_turns (status, updated_at)`,
  // The normalized room/message tables remain the source of truth. This log is
  // a bounded replay window used by clients to fill Socket.IO delivery gaps.
  // Stream rows intentionally have no FK to rooms so a room.deleted tombstone
  // remains replayable after the room itself has gone.
  `CREATE TABLE IF NOT EXISTS room_event_streams (
    room_id TEXT PRIMARY KEY,
    head_seq BIGINT NOT NULL DEFAULT 0 CHECK (head_seq >= 0),
    min_available_seq BIGINT NOT NULL DEFAULT 1 CHECK (min_available_seq >= 1),
    deleted_at TIMESTAMPTZ,
    deleted_reader_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `ALTER TABLE room_event_streams ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ`,
  `ALTER TABLE room_event_streams ADD COLUMN IF NOT EXISTS deleted_reader_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]`,
  `CREATE TABLE IF NOT EXISTS room_events (
    room_id TEXT NOT NULL REFERENCES room_event_streams(room_id) ON DELETE CASCADE,
    seq BIGINT NOT NULL CHECK (seq > 0),
    event_type TEXT NOT NULL CHECK (event_type IN (
      'messages.upserted',
      'messages.deleted',
      'agent_turns.upserted',
      'agent_turns.deleted',
      'members.changed',
      'members.upserted',
      'members.deleted',
      'room.updated',
      'room.deleted'
    )),
    schema_version SMALLINT NOT NULL DEFAULT 1 CHECK (schema_version = 1),
    payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (room_id, seq)
  )`,
  `ALTER TABLE room_events ADD COLUMN IF NOT EXISTS schema_version SMALLINT NOT NULL DEFAULT 1`,
  `CREATE INDEX IF NOT EXISTS idx_room_events_created_at
    ON room_events (created_at)`,
  `INSERT INTO room_event_streams (room_id, head_seq, min_available_seq, updated_at)
    SELECT id, 0, 1, NOW()
    FROM rooms
    ON CONFLICT (room_id) DO NOTHING`,
  `CREATE TABLE IF NOT EXISTS code_agent_room_leases (
    room_id TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
    turn_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    fence BIGINT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_code_agent_room_leases_expiry
    ON code_agent_room_leases (expires_at)`,
  `CREATE TABLE IF NOT EXISTS ai_stream_owner_leases (
    owner_id TEXT PRIMARY KEY,
    instance_id TEXT NOT NULL,
    last_heartbeat_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_ai_stream_owner_leases_expiry
    ON ai_stream_owner_leases (expires_at)`,
  `CREATE TABLE IF NOT EXISTS media_assets (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    message_id TEXT UNIQUE REFERENCES room_messages(id) ON DELETE SET NULL,
    object_key TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK (kind IN ('image', 'video', 'audio', 'file')),
    mime_type TEXT NOT NULL,
    byte_size INTEGER NOT NULL,
    filename TEXT,
    width INTEGER,
    height INTEGER,
    duration_ms INTEGER,
    uploaded_by_client_id TEXT,
    created_at TIMESTAMPTZ NOT NULL
  )`,
  `ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS filename TEXT`,
  `ALTER TABLE media_assets DROP CONSTRAINT IF EXISTS media_assets_kind_check`,
  `ALTER TABLE media_assets ADD CONSTRAINT media_assets_kind_check
    CHECK (kind IN ('image', 'video', 'audio', 'file'))`,
  `CREATE INDEX IF NOT EXISTS idx_media_assets_room
    ON media_assets (room_id, created_at ASC)`,
  `CREATE INDEX IF NOT EXISTS idx_media_assets_history
    ON media_assets (room_id, kind, created_at DESC, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_media_assets_message
    ON media_assets (message_id)`,
  `CREATE TABLE IF NOT EXISTS pending_media_uploads (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    object_key TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK (kind IN ('image', 'video', 'audio', 'file')),
    mime_type TEXT NOT NULL,
    byte_size INTEGER NOT NULL,
    filename TEXT,
    uploaded_by_client_id TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL
  )`,
  `ALTER TABLE pending_media_uploads ADD COLUMN IF NOT EXISTS filename TEXT`,
  `ALTER TABLE pending_media_uploads DROP CONSTRAINT IF EXISTS pending_media_uploads_kind_check`,
  `ALTER TABLE pending_media_uploads ADD CONSTRAINT pending_media_uploads_kind_check
    CHECK (kind IN ('image', 'video', 'audio', 'file'))`,
  `CREATE INDEX IF NOT EXISTS idx_pending_media_uploads_expires
    ON pending_media_uploads (expires_at ASC)`,
  `CREATE TABLE IF NOT EXISTS audio_transcriptions (
    asset_id TEXT PRIMARY KEY REFERENCES media_assets(id) ON DELETE CASCADE,
    room_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    requested_by_client_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
    transcript TEXT,
    language_code TEXT,
    provider TEXT NOT NULL CHECK (provider IN ('assemblyai')),
    provider_transcript_id TEXT,
    error TEXT,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    completed_at TIMESTAMPTZ
  )`,
  `CREATE INDEX IF NOT EXISTS idx_audio_transcriptions_room_message
    ON audio_transcriptions (room_id, message_id)`,
  `CREATE TABLE IF NOT EXISTS room_ai_cost_totals (
    room_id TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
    total_usd NUMERIC(18, 9) NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS observability_events (
    id TEXT PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL,
    level TEXT NOT NULL CHECK (level IN ('debug', 'info', 'warn', 'error')),
    event TEXT NOT NULL,
    room_id TEXT,
    turn_id TEXT,
    session_id TEXT,
    client_id TEXT,
    provider TEXT,
    model TEXT,
    duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
    cost_usd NUMERIC(18, 9),
    error_code TEXT,
    error_message TEXT,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb
  )`,
  `ALTER TABLE observability_events ADD COLUMN IF NOT EXISTS session_id TEXT`,
  `ALTER TABLE observability_events ADD COLUMN IF NOT EXISTS provider TEXT`,
  `ALTER TABLE observability_events ADD COLUMN IF NOT EXISTS model TEXT`,
  `ALTER TABLE observability_events ADD COLUMN IF NOT EXISTS duration_ms INTEGER`,
  `ALTER TABLE observability_events ADD COLUMN IF NOT EXISTS cost_usd NUMERIC(18, 9)`,
  `ALTER TABLE observability_events ADD COLUMN IF NOT EXISTS error_code TEXT`,
  `ALTER TABLE observability_events ADD COLUMN IF NOT EXISTS error_message TEXT`,
  `ALTER TABLE observability_events ADD COLUMN IF NOT EXISTS payload JSONB NOT NULL DEFAULT '{}'::jsonb`,
  `ALTER TABLE observability_events DROP CONSTRAINT IF EXISTS observability_events_level_check`,
  `ALTER TABLE observability_events ADD CONSTRAINT observability_events_level_check
    CHECK (level IN ('debug', 'info', 'warn', 'error'))`,
  `ALTER TABLE observability_events DROP CONSTRAINT IF EXISTS observability_events_duration_ms_check`,
  `ALTER TABLE observability_events ADD CONSTRAINT observability_events_duration_ms_check
    CHECK (duration_ms IS NULL OR duration_ms >= 0)`,
  `CREATE INDEX IF NOT EXISTS idx_observability_events_turn_created
    ON observability_events (turn_id, created_at ASC)
    WHERE turn_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_observability_events_room_created
    ON observability_events (room_id, created_at ASC)
    WHERE room_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_observability_events_session_created
    ON observability_events (session_id, created_at ASC)
    WHERE session_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_observability_events_event_created
    ON observability_events (event, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_observability_events_level_created
    ON observability_events (level, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS assistant_runs (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    requested_by_client_id TEXT NOT NULL,
    user_message_id TEXT,
    ai_message_id TEXT NOT NULL REFERENCES room_messages(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'complete', 'error', 'cancelled')),
    model_id TEXT NOT NULL,
    api_model TEXT NOT NULL,
    provider TEXT NOT NULL CHECK (provider IN ('openai', 'openrouter', 'deepseek', 'anthropic')),
    role_name TEXT,
    system_prompt TEXT,
    max_context_messages INTEGER,
    retry_for_message_id TEXT,
    edited_message_id TEXT,
    error TEXT,
    metadata JSONB,
    created_at TIMESTAMPTZ NOT NULL,
    queued_at TIMESTAMPTZ NOT NULL,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_assistant_runs_room_created
    ON assistant_runs (room_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_assistant_runs_status_updated
    ON assistant_runs (status, updated_at)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_assistant_runs_ai_message
    ON assistant_runs (ai_message_id)`,
  `CREATE TABLE IF NOT EXISTS outbox_events (
    id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    aggregate_type TEXT NOT NULL,
    aggregate_id TEXT NOT NULL,
    room_id TEXT,
    payload JSONB NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'processed', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    available_at TIMESTAMPTZ NOT NULL,
    locked_at TIMESTAMPTZ,
    locked_by TEXT,
    processed_at TIMESTAMPTZ,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_outbox_events_claim
    ON outbox_events (status, available_at, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_outbox_events_aggregate
    ON outbox_events (aggregate_type, aggregate_id, created_at)`,
  // Global per-client profile data (currently just the display nickname),
  // keyed by the persistent clientId rather than a room.
  `CREATE TABLE IF NOT EXISTS client_profiles (
    client_id TEXT PRIMARY KEY,
    nickname TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    primary_client_id TEXT NOT NULL UNIQUE,
    display_name TEXT,
    avatar_url TEXT,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    last_login_at TIMESTAMPTZ
  )`,
  `CREATE TABLE IF NOT EXISTS account_identities (
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    provider TEXT NOT NULL CHECK (provider IN ('google')),
    provider_subject TEXT NOT NULL,
    email TEXT,
    email_verified BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (provider, provider_subject)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_account_identities_account_id
    ON account_identities (account_id)`,
  `CREATE TABLE IF NOT EXISTS client_account_links (
    client_id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
    linked_at TIMESTAMPTZ NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_client_account_links_account_id
    ON client_account_links (account_id)`,
  `CREATE TABLE IF NOT EXISTS push_subscriptions (
    endpoint TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    browser_instance_id TEXT,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    user_agent TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS browser_instance_id TEXT`,
  `CREATE INDEX IF NOT EXISTS idx_push_subscriptions_client_id
    ON push_subscriptions (client_id)`,
  `CREATE INDEX IF NOT EXISTS idx_push_subscriptions_browser_instance_id
    ON push_subscriptions (browser_instance_id)`,
  `CREATE TABLE IF NOT EXISTS client_passwords (
    client_id TEXT PRIMARY KEY,
    password_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS client_auth_tokens (
    token_hash TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    account_id TEXT,
    auth_method TEXT CHECK (auth_method IS NULL OR auth_method IN ('password', 'google')),
    created_at TIMESTAMPTZ NOT NULL,
    last_used_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ
  )`,
  `ALTER TABLE client_auth_tokens ADD COLUMN IF NOT EXISTS account_id TEXT`,
  `ALTER TABLE client_auth_tokens ADD COLUMN IF NOT EXISTS auth_method TEXT`,
  `ALTER TABLE client_auth_tokens DROP CONSTRAINT IF EXISTS client_auth_tokens_auth_method_check`,
  `ALTER TABLE client_auth_tokens ADD CONSTRAINT client_auth_tokens_auth_method_check
    CHECK (auth_method IS NULL OR auth_method IN ('password', 'google'))`,
  `ALTER TABLE client_auth_tokens ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ`,
  `CREATE INDEX IF NOT EXISTS idx_client_auth_tokens_client_id
    ON client_auth_tokens (client_id)`,
  `CREATE INDEX IF NOT EXISTS idx_client_auth_tokens_account_id
    ON client_auth_tokens (account_id)`,
  `CREATE TABLE IF NOT EXISTS codex_connections (
    client_id TEXT PRIMARY KEY,
    provider TEXT NOT NULL DEFAULT 'codex' CHECK (provider = 'codex'),
    status TEXT NOT NULL CHECK (status IN ('pending', 'connected', 'reauth_required', 'disconnected')),
    encrypted_auth_json JSONB,
    auth_version INTEGER NOT NULL DEFAULT 0,
    key_version TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    last_validated_at TIMESTAMPTZ,
    last_used_at TIMESTAMPTZ,
    active_run_id TEXT,
    locked_until TIMESTAMPTZ,
    auth_refresh_owner_id TEXT,
    auth_refresh_locked_until TIMESTAMPTZ,
    last_error TEXT
  )`,
  `ALTER TABLE codex_connections ADD COLUMN IF NOT EXISTS encrypted_auth_json JSONB`,
  `ALTER TABLE codex_connections ADD COLUMN IF NOT EXISTS auth_version INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE codex_connections ADD COLUMN IF NOT EXISTS key_version TEXT NOT NULL DEFAULT 'v1'`,
  `ALTER TABLE codex_connections ADD COLUMN IF NOT EXISTS last_validated_at TIMESTAMPTZ`,
  `ALTER TABLE codex_connections ADD COLUMN IF NOT EXISTS last_used_at TIMESTAMPTZ`,
  `ALTER TABLE codex_connections ADD COLUMN IF NOT EXISTS active_run_id TEXT`,
  `ALTER TABLE codex_connections ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ`,
  `ALTER TABLE codex_connections ADD COLUMN IF NOT EXISTS auth_refresh_owner_id TEXT`,
  `ALTER TABLE codex_connections ADD COLUMN IF NOT EXISTS auth_refresh_locked_until TIMESTAMPTZ`,
  `ALTER TABLE codex_connections ADD COLUMN IF NOT EXISTS last_error TEXT`,
  `ALTER TABLE codex_connections DROP CONSTRAINT IF EXISTS codex_connections_provider_check`,
  `ALTER TABLE codex_connections ADD CONSTRAINT codex_connections_provider_check
    CHECK (provider = 'codex')`,
  `ALTER TABLE codex_connections DROP CONSTRAINT IF EXISTS codex_connections_status_check`,
  `ALTER TABLE codex_connections ADD CONSTRAINT codex_connections_status_check
    CHECK (status IN ('pending', 'connected', 'reauth_required', 'disconnected'))`,
  `CREATE INDEX IF NOT EXISTS idx_codex_connections_status_updated
    ON codex_connections (status, updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_codex_connections_locked_until
    ON codex_connections (locked_until)
    WHERE locked_until IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_codex_connections_auth_refresh_locked_until
    ON codex_connections (auth_refresh_locked_until)
    WHERE auth_refresh_locked_until IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS github_connections (
    client_id TEXT PRIMARY KEY,
    provider TEXT NOT NULL DEFAULT 'github' CHECK (provider = 'github'),
    status TEXT NOT NULL CHECK (status IN ('connected', 'reauth_required')),
    encrypted_token JSONB NOT NULL,
    auth_version INTEGER NOT NULL DEFAULT 0,
    key_version TEXT NOT NULL,
    account_summary JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    last_validated_at TIMESTAMPTZ NOT NULL,
    last_used_at TIMESTAMPTZ,
    last_error TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_github_connections_status_updated
    ON github_connections (status, updated_at DESC)`,
];

// Immutable migrations are applied only by the dedicated schema migration
// command and recorded with a checksum. POSTGRES_SCHEMA_SQL is the frozen
// 0000 bootstrap for a fresh database; do not append or edit it after checksum
// adoption. Every later schema or data change belongs in a fresh migration ID.
export interface PostgresMigration {
  id: string;
  sql: string;
}

export const POSTGRES_MIGRATIONS: PostgresMigration[] = [
  {
    // Backfill an 'owner' membership row for every existing room's creator, so
    // rooms created before room_members existed still have an owner record.
    id: '0001_backfill_room_member_owners',
    sql: `INSERT INTO room_members (room_id, client_id, role, joined_at)
      SELECT id, creator_id, 'owner', created_at
      FROM rooms
      ON CONFLICT (room_id, client_id) DO UPDATE SET
        role = CASE
          WHEN room_members.role = 'owner' THEN 'owner'
          ELSE EXCLUDED.role
        END`,
  },
  {
    // snapshotSeq/afterSeq is now the sole durable synchronization cursor.
    // Drop the two superseded counters instead of dual-writing them forever.
    id: '0002_drop_room_version_columns',
    sql: `ALTER TABLE rooms
      DROP COLUMN IF EXISTS message_version,
      DROP COLUMN IF EXISTS room_version`,
  },
  {
    // Replace the old ID-only/current-state-hydrated replay log atomically.
    // Canonical mutations enqueue changed aggregate IDs inside their transaction;
    // a deferred trigger materializes safe immutable after-images only after every
    // row in that domain transaction (including media_assets) has been written.
    id: '0003_room_events_immutable_after_images',
    sql: `
      LOCK TABLE rooms, room_messages, room_agent_turns, room_members, media_assets,
        room_event_streams, room_events IN ACCESS EXCLUSIVE MODE;

      DROP TRIGGER IF EXISTS room_messages_event_insert ON room_messages;
      DROP TRIGGER IF EXISTS room_messages_event_update ON room_messages;
      DROP TRIGGER IF EXISTS room_messages_event_delete ON room_messages;
      DROP TRIGGER IF EXISTS room_agent_turns_event_insert ON room_agent_turns;
      DROP TRIGGER IF EXISTS room_agent_turns_event_update ON room_agent_turns;
      DROP TRIGGER IF EXISTS room_agent_turns_event_delete ON room_agent_turns;
      DROP TRIGGER IF EXISTS rooms_event_insert ON rooms;
      DROP TRIGGER IF EXISTS rooms_event_update ON rooms;
      DROP TRIGGER IF EXISTS rooms_event_delete ON rooms;

      DROP FUNCTION IF EXISTS capture_inserted_room_messages();
      DROP FUNCTION IF EXISTS capture_updated_room_messages();
      DROP FUNCTION IF EXISTS capture_deleted_room_messages();
      DROP FUNCTION IF EXISTS capture_upserted_room_agent_turns();
      DROP FUNCTION IF EXISTS capture_deleted_room_agent_turns();
      DROP FUNCTION IF EXISTS capture_inserted_rooms();
      DROP FUNCTION IF EXISTS capture_updated_rooms();
      DROP FUNCTION IF EXISTS capture_deleted_rooms();

      ALTER TABLE room_events
        ADD COLUMN IF NOT EXISTS schema_version SMALLINT NOT NULL DEFAULT 1;
      ALTER TABLE room_events DROP CONSTRAINT IF EXISTS room_events_schema_version_check;
      ALTER TABLE room_events ADD CONSTRAINT room_events_schema_version_check
        CHECK (schema_version = 1);
      ALTER TABLE room_events DROP CONSTRAINT IF EXISTS room_events_event_type_check;
      ALTER TABLE room_events ADD CONSTRAINT room_events_event_type_check CHECK (event_type IN (
        'messages.upserted',
        'messages.deleted',
        'agent_turns.upserted',
        'agent_turns.deleted',
        'members.changed',
        'members.upserted',
        'members.deleted',
        'room.updated',
        'room.deleted'
      ));

      CREATE TABLE IF NOT EXISTS room_event_pending_changes (
        transaction_id BIGINT NOT NULL,
        room_id TEXT NOT NULL,
        entity_type TEXT NOT NULL CHECK (entity_type IN ('room', 'message', 'agent_turn', 'member')),
        entity_id TEXT NOT NULL,
        changed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (transaction_id, room_id, entity_type, entity_id)
      );
      CREATE INDEX IF NOT EXISTS idx_room_event_pending_changes_transaction
        ON room_event_pending_changes (transaction_id);

      CREATE OR REPLACE FUNCTION append_room_event(
        target_room_id TEXT,
        target_event_type TEXT,
        target_payload JSONB
      ) RETURNS BIGINT AS $$
      DECLARE
        next_seq BIGINT;
      BEGIN
        INSERT INTO room_event_streams (room_id, head_seq, min_available_seq, updated_at)
        VALUES (target_room_id, 0, 1, NOW())
        ON CONFLICT (room_id) DO NOTHING;

        UPDATE room_event_streams
        SET head_seq = head_seq + 1,
          updated_at = NOW()
        WHERE room_id = target_room_id
        RETURNING head_seq INTO next_seq;

        INSERT INTO room_events (room_id, seq, event_type, schema_version, payload, created_at)
        VALUES (target_room_id, next_seq, target_event_type, 1, target_payload, NOW());

        PERFORM pg_notify(
          'room_event_committed',
          json_build_object('roomId', target_room_id, 'headSeq', next_seq)::text
        );
        RETURN next_seq;
      END;
      $$ LANGUAGE plpgsql;

      CREATE OR REPLACE FUNCTION enqueue_room_event_change(
        target_room_id TEXT,
        target_entity_type TEXT,
        target_entity_id TEXT
      ) RETURNS VOID AS $$
      BEGIN
        INSERT INTO room_event_pending_changes (
          transaction_id, room_id, entity_type, entity_id, changed_at
        ) VALUES (
          txid_current(), target_room_id, target_entity_type, target_entity_id, clock_timestamp()
        )
        ON CONFLICT (transaction_id, room_id, entity_type, entity_id)
        DO UPDATE SET changed_at = EXCLUDED.changed_at;
      END;
      $$ LANGUAGE plpgsql;

      CREATE OR REPLACE FUNCTION queue_room_event_entity_change()
      RETURNS TRIGGER AS $$
      DECLARE
        target_room_id TEXT;
        target_entity_id TEXT;
      BEGIN
        IF TG_OP = 'UPDATE'
          AND TG_TABLE_NAME = 'room_messages'
          AND (to_jsonb(NEW) - ARRAY['ai_stream_owner_id', 'ai_stream_fence']::TEXT[])
            = (to_jsonb(OLD) - ARRAY['ai_stream_owner_id', 'ai_stream_fence']::TEXT[])
        THEN
          RETURN NEW;
        END IF;
        IF TG_OP = 'DELETE' THEN
          target_room_id := OLD.room_id;
          IF TG_TABLE_NAME = 'room_members' THEN
            target_entity_id := OLD.client_id;
          ELSE
            target_entity_id := OLD.id;
          END IF;
        ELSE
          target_room_id := NEW.room_id;
          IF TG_TABLE_NAME = 'room_members' THEN
            target_entity_id := NEW.client_id;
          ELSE
            target_entity_id := NEW.id;
          END IF;
        END IF;
        IF TG_TABLE_NAME = 'room_messages' THEN
          PERFORM enqueue_room_event_change(target_room_id, 'message', target_entity_id);
        ELSIF TG_TABLE_NAME = 'room_agent_turns' THEN
          PERFORM enqueue_room_event_change(target_room_id, 'agent_turn', target_entity_id);
        ELSIF TG_TABLE_NAME = 'room_members' THEN
          PERFORM enqueue_room_event_change(target_room_id, 'member', target_entity_id);
        END IF;
        IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;

      CREATE OR REPLACE FUNCTION queue_media_asset_message_change()
      RETURNS TRIGGER AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          IF OLD.message_id IS NOT NULL THEN
            PERFORM enqueue_room_event_change(OLD.room_id, 'message', OLD.message_id);
          END IF;
          RETURN OLD;
        END IF;
        IF TG_OP = 'UPDATE' AND OLD.message_id IS NOT NULL THEN
          PERFORM enqueue_room_event_change(OLD.room_id, 'message', OLD.message_id);
        END IF;
        IF NEW.message_id IS NOT NULL THEN
          PERFORM enqueue_room_event_change(NEW.room_id, 'message', NEW.message_id);
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;

      CREATE OR REPLACE FUNCTION queue_active_room_change()
      RETURNS TRIGGER AS $$
      BEGIN
        INSERT INTO room_event_streams (room_id, head_seq, min_available_seq, updated_at)
        VALUES (NEW.id, 0, 1, NOW())
        ON CONFLICT (room_id) DO UPDATE SET
          deleted_at = NULL,
          deleted_reader_ids = ARRAY[]::TEXT[],
          updated_at = NOW();
        PERFORM enqueue_room_event_change(NEW.id, 'room', NEW.id);
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;

      CREATE OR REPLACE FUNCTION queue_deleted_room_change()
      RETURNS TRIGGER AS $$
      DECLARE
        reader_ids TEXT[];
      BEGIN
        SELECT COALESCE(array_agg(reader_id ORDER BY reader_id), ARRAY[]::TEXT[])
        INTO reader_ids
        FROM (
          SELECT client_id AS reader_id FROM room_members WHERE room_id = OLD.id
          UNION
          SELECT OLD.creator_id AS reader_id
        ) AS readers;

        INSERT INTO room_event_streams (
          room_id, head_seq, min_available_seq, deleted_at, deleted_reader_ids, updated_at
        ) VALUES (
          OLD.id, 0, 1, NOW(), reader_ids, NOW()
        )
        ON CONFLICT (room_id) DO UPDATE SET
          deleted_at = EXCLUDED.deleted_at,
          deleted_reader_ids = EXCLUDED.deleted_reader_ids,
          updated_at = NOW();
        PERFORM enqueue_room_event_change(OLD.id, 'room', OLD.id);
        RETURN OLD;
      END;
      $$ LANGUAGE plpgsql;

      CREATE OR REPLACE FUNCTION flush_room_event_changes()
      RETURNS TRIGGER AS $$
      DECLARE
        current_transaction_id BIGINT := txid_current();
        changed_room RECORD;
        room_snapshot JSONB;
        message_rows JSONB;
        media_rows JSONB;
        deleted_message_ids JSONB;
        turn_rows JSONB;
        deleted_turn_ids JSONB;
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM room_event_pending_changes
          WHERE transaction_id = current_transaction_id
        ) THEN
          RETURN NULL;
        END IF;

        FOR changed_room IN
          SELECT DISTINCT room_id
          FROM room_event_pending_changes
          WHERE transaction_id = current_transaction_id
          ORDER BY room_id
        LOOP
          SELECT jsonb_build_object(
            'id', room_row.id,
            'name', room_row.name,
            'description', room_row.description,
            'created_at', room_row.created_at,
            'last_activity_at', room_row.last_activity_at,
            'creator_id', room_row.creator_id,
            'has_password', room_row.password_hash IS NOT NULL,
            'posting_schedule', room_row.posting_schedule,
            'type', room_row.type,
            'sandbox_id', room_row.sandbox_id,
            'sandbox_status', room_row.sandbox_status,
            'sandbox_updated_at', room_row.sandbox_updated_at,
            'sandbox_artifact_version', room_row.sandbox_artifact_version,
            'sandbox_code_agent_source_ref', room_row.sandbox_code_agent_source_ref,
            'code_agent_session_id', room_row.code_agent_session_id,
            'code_agent_status', room_row.code_agent_status,
            'code_agent_access', room_row.code_agent_access,
            'code_agent_mode', room_row.code_agent_mode,
            'code_agent_backend', room_row.code_agent_backend,
            'updated_at', room_row.updated_at
          )
          INTO room_snapshot
          FROM rooms AS room_row
          WHERE room_row.id = changed_room.room_id;

          IF room_snapshot IS NULL THEN
            IF EXISTS (
              SELECT 1 FROM room_event_pending_changes
              WHERE transaction_id = current_transaction_id
                AND room_id = changed_room.room_id
                AND entity_type = 'room'
            ) THEN
              PERFORM append_room_event(
                changed_room.room_id,
                'room.deleted',
                jsonb_build_object(
                  'roomId', changed_room.room_id,
                  'deletedAt', COALESCE(
                    (SELECT deleted_at FROM room_event_streams WHERE room_id = changed_room.room_id),
                    NOW()
                  )
                )
              );
            END IF;
            CONTINUE;
          END IF;

          IF EXISTS (
            SELECT 1 FROM room_event_pending_changes
            WHERE transaction_id = current_transaction_id
              AND room_id = changed_room.room_id
              AND entity_type = 'room'
          ) THEN
            PERFORM append_room_event(
              changed_room.room_id,
              'room.updated',
              jsonb_build_object('roomRow', room_snapshot)
            );
          END IF;

          IF EXISTS (
            SELECT 1 FROM room_event_pending_changes
            WHERE transaction_id = current_transaction_id
              AND room_id = changed_room.room_id
              AND entity_type = 'member'
          ) THEN
            PERFORM append_room_event(
              changed_room.room_id,
              'members.changed',
              '{}'::jsonb
            );
          END IF;

          SELECT COALESCE(
            jsonb_agg(jsonb_build_object(
              'id', message_row.id,
              'room_id', message_row.room_id,
              'client_id', message_row.client_id,
              'client_message_id', message_row.client_message_id,
              'client_batch_id', message_row.client_batch_id,
              'client_batch_index', message_row.client_batch_index,
              'content', message_row.content,
              'timestamp', message_row.timestamp,
              'updated_at', message_row.updated_at,
              'message_type', message_row.message_type,
              'username', message_row.username,
              'avatar', message_row.avatar,
              'mime_type', message_row.mime_type,
              'status', message_row.status,
              'turn_id', message_row.turn_id,
              'model_step_id', message_row.model_step_id,
              'model_step_sequence', message_row.model_step_sequence,
              'tool_call_id', message_row.tool_call_id,
              'tool_name', message_row.tool_name,
              'tool_args', message_row.tool_args,
              'tool_output_preview', message_row.tool_output_preview,
              'exit_code', message_row.exit_code,
              'is_error', message_row.is_error,
              'ai_model', message_row.ai_model,
              'usage', message_row.usage,
              'cost', message_row.cost,
              'reply_to', message_row.reply_to,
              'ui_payload', message_row.ui_payload,
              'code_agent_mode', message_row.code_agent_mode,
              'code_agent_queued_input', message_row.code_agent_queued_input,
              'code_agent_image_message_ids', message_row.code_agent_image_message_ids
            ) ORDER BY message_row.position),
            '[]'::jsonb
          )
          INTO message_rows
          FROM room_messages AS message_row
          JOIN room_event_pending_changes AS pending
            ON pending.transaction_id = current_transaction_id
            AND pending.room_id = message_row.room_id
            AND pending.entity_type = 'message'
            AND pending.entity_id = message_row.id
          WHERE message_row.room_id = changed_room.room_id;

          SELECT COALESCE(
            jsonb_agg(
              jsonb_strip_nulls(jsonb_build_object(
                'id', asset.id,
                'message_id', asset.message_id,
                'kind', asset.kind,
                'mime_type', asset.mime_type,
                'byte_size', asset.byte_size,
                'filename', asset.filename,
                'width', asset.width,
                'height', asset.height,
                'duration_ms', asset.duration_ms,
                'created_at', asset.created_at
              )) ORDER BY asset.id
            ),
            '[]'::jsonb
          )
          INTO media_rows
          FROM media_assets AS asset
          JOIN room_event_pending_changes AS pending
            ON pending.transaction_id = current_transaction_id
            AND pending.room_id = asset.room_id
            AND pending.entity_type = 'message'
            AND pending.entity_id = asset.message_id
          WHERE asset.room_id = changed_room.room_id;

          SELECT COALESCE(jsonb_agg(pending.entity_id ORDER BY pending.entity_id), '[]'::jsonb)
          INTO deleted_message_ids
          FROM room_event_pending_changes AS pending
          LEFT JOIN room_messages AS message_row
            ON message_row.room_id = pending.room_id
            AND message_row.id = pending.entity_id
          WHERE pending.transaction_id = current_transaction_id
            AND pending.room_id = changed_room.room_id
            AND pending.entity_type = 'message'
            AND message_row.id IS NULL;

          IF jsonb_array_length(message_rows) > 0 THEN
            PERFORM append_room_event(
              changed_room.room_id,
              'messages.upserted',
              jsonb_build_object('messageRows', message_rows, 'mediaAssets', media_rows)
            );
          END IF;
          IF jsonb_array_length(deleted_message_ids) > 0 THEN
            PERFORM append_room_event(
              changed_room.room_id,
              'messages.deleted',
              jsonb_build_object('messageIds', deleted_message_ids, 'deletedAt', NOW())
            );
          END IF;

          SELECT COALESCE(
            jsonb_agg(jsonb_build_object(
              'id', turn_row.id,
              'room_id', turn_row.room_id,
              'status', turn_row.status,
              'started_at', turn_row.started_at,
              'completed_at', turn_row.completed_at,
              'final_message_id', turn_row.final_message_id,
              'backend', turn_row.backend,
              'assistant_name', turn_row.assistant_name,
              'phase', turn_row.phase,
              'phase_message', turn_row.phase_message,
              'last_heartbeat_at', turn_row.last_heartbeat_at,
              'updated_at', turn_row.updated_at
            ) ORDER BY turn_row.id),
            '[]'::jsonb
          )
          INTO turn_rows
          FROM room_agent_turns AS turn_row
          JOIN room_event_pending_changes AS pending
            ON pending.transaction_id = current_transaction_id
            AND pending.room_id = turn_row.room_id
            AND pending.entity_type = 'agent_turn'
            AND pending.entity_id = turn_row.id
          WHERE turn_row.room_id = changed_room.room_id;

          SELECT COALESCE(jsonb_agg(pending.entity_id ORDER BY pending.entity_id), '[]'::jsonb)
          INTO deleted_turn_ids
          FROM room_event_pending_changes AS pending
          LEFT JOIN room_agent_turns AS turn_row
            ON turn_row.room_id = pending.room_id
            AND turn_row.id = pending.entity_id
          WHERE pending.transaction_id = current_transaction_id
            AND pending.room_id = changed_room.room_id
            AND pending.entity_type = 'agent_turn'
            AND turn_row.id IS NULL;

          IF jsonb_array_length(turn_rows) > 0 THEN
            PERFORM append_room_event(
              changed_room.room_id,
              'agent_turns.upserted',
              jsonb_build_object('turnRows', turn_rows)
            );
          END IF;
          IF jsonb_array_length(deleted_turn_ids) > 0 THEN
            PERFORM append_room_event(
              changed_room.room_id,
              'agent_turns.deleted',
              jsonb_build_object('turnIds', deleted_turn_ids, 'deletedAt', NOW())
            );
          END IF;
        END LOOP;

        DELETE FROM room_event_pending_changes
        WHERE transaction_id = current_transaction_id;
        RETURN NULL;
      END;
      $$ LANGUAGE plpgsql;

      CREATE TRIGGER room_messages_queue_event_change
        AFTER INSERT OR UPDATE OR DELETE ON room_messages
        FOR EACH ROW EXECUTE FUNCTION queue_room_event_entity_change();
      CREATE TRIGGER room_agent_turns_queue_event_change
        AFTER INSERT OR UPDATE OR DELETE ON room_agent_turns
        FOR EACH ROW EXECUTE FUNCTION queue_room_event_entity_change();
      CREATE TRIGGER room_members_queue_event_change
        AFTER INSERT OR UPDATE OR DELETE ON room_members
        FOR EACH ROW EXECUTE FUNCTION queue_room_event_entity_change();
      CREATE TRIGGER media_assets_queue_message_event_change
        AFTER INSERT OR UPDATE OR DELETE ON media_assets
        FOR EACH ROW EXECUTE FUNCTION queue_media_asset_message_change();
      CREATE TRIGGER rooms_queue_insert_event_change
        AFTER INSERT ON rooms
        FOR EACH ROW EXECUTE FUNCTION queue_active_room_change();
      CREATE TRIGGER rooms_queue_update_event_change
        AFTER UPDATE ON rooms
        FOR EACH ROW
        WHEN (
          NEW.name IS DISTINCT FROM OLD.name
          OR NEW.description IS DISTINCT FROM OLD.description
          OR NEW.creator_id IS DISTINCT FROM OLD.creator_id
          OR NEW.password_hash IS DISTINCT FROM OLD.password_hash
          OR NEW.posting_schedule IS DISTINCT FROM OLD.posting_schedule
          OR NEW.type IS DISTINCT FROM OLD.type
          OR NEW.sandbox_id IS DISTINCT FROM OLD.sandbox_id
          OR NEW.sandbox_status IS DISTINCT FROM OLD.sandbox_status
          OR NEW.sandbox_updated_at IS DISTINCT FROM OLD.sandbox_updated_at
          OR NEW.sandbox_artifact_version IS DISTINCT FROM OLD.sandbox_artifact_version
          OR NEW.sandbox_code_agent_source_ref IS DISTINCT FROM OLD.sandbox_code_agent_source_ref
          OR NEW.code_agent_session_id IS DISTINCT FROM OLD.code_agent_session_id
          OR NEW.code_agent_status IS DISTINCT FROM OLD.code_agent_status
          OR NEW.code_agent_access IS DISTINCT FROM OLD.code_agent_access
          OR NEW.code_agent_mode IS DISTINCT FROM OLD.code_agent_mode
          OR NEW.code_agent_backend IS DISTINCT FROM OLD.code_agent_backend
        )
        EXECUTE FUNCTION queue_active_room_change();
      CREATE TRIGGER rooms_queue_delete_event_change
        BEFORE DELETE ON rooms
        FOR EACH ROW EXECUTE FUNCTION queue_deleted_room_change();
      CREATE CONSTRAINT TRIGGER room_event_pending_changes_flush
        AFTER INSERT ON room_event_pending_changes
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION flush_room_event_changes();

      DELETE FROM room_events;
      UPDATE room_event_streams
      SET min_available_seq = head_seq + 1,
        updated_at = NOW()
      WHERE deleted_at IS NULL;

      DO $$
      DECLARE
        deleted_stream RECORD;
        tombstone_seq BIGINT;
      BEGIN
        FOR deleted_stream IN
          SELECT room_id, deleted_at
          FROM room_event_streams
          WHERE deleted_at IS NOT NULL
          ORDER BY room_id
        LOOP
          tombstone_seq := append_room_event(
            deleted_stream.room_id,
            'room.deleted',
            jsonb_build_object(
              'roomId', deleted_stream.room_id,
              'deletedAt', deleted_stream.deleted_at
            )
          );
          UPDATE room_event_streams
          SET min_available_seq = tombstone_seq,
            updated_at = NOW()
          WHERE room_id = deleted_stream.room_id;
        END LOOP;
      END;
      $$;
    `,
  },
  {
    // Pre-production privacy repair for databases that already applied the
    // original V1 member after-image writer. Public room events intentionally
    // reveal only that membership changed; privileged member/role projections
    // remain behind get_room_role_members authorization.
    id: '0004_public_member_change_events',
    sql: `
      LOCK TABLE room_members, room_event_pending_changes, room_event_streams, room_events
        IN ACCESS EXCLUSIVE MODE;

      ALTER TABLE room_events DROP CONSTRAINT IF EXISTS room_events_event_type_check;
      UPDATE room_events
      SET event_type = 'members.changed',
        payload = '{}'::jsonb
      WHERE event_type IN ('members.upserted', 'members.deleted');
      ALTER TABLE room_events ADD CONSTRAINT room_events_event_type_check CHECK (event_type IN (
        'messages.upserted',
        'messages.deleted',
        'agent_turns.upserted',
        'agent_turns.deleted',
        'members.changed',
        'room.updated',
        'room.deleted'
      ));

      DROP TRIGGER IF EXISTS room_members_queue_event_change ON room_members;
      DELETE FROM room_event_pending_changes WHERE entity_type = 'member';
      ALTER TABLE room_event_pending_changes
        DROP CONSTRAINT IF EXISTS room_event_pending_changes_entity_type_check;
      ALTER TABLE room_event_pending_changes
        ADD CONSTRAINT room_event_pending_changes_entity_type_check
        CHECK (entity_type IN ('room', 'message', 'agent_turn', 'member_signal'));

      CREATE OR REPLACE FUNCTION queue_public_member_change()
      RETURNS TRIGGER AS $$
      DECLARE
        target_room_id TEXT;
      BEGIN
        target_room_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.room_id ELSE NEW.room_id END;
        PERFORM enqueue_room_event_change(target_room_id, 'member_signal', '__members__');
        IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;

      CREATE OR REPLACE FUNCTION flush_public_member_change()
      RETURNS TRIGGER AS $$
      BEGIN
        IF NEW.entity_type = 'member_signal'
          AND EXISTS (SELECT 1 FROM rooms WHERE id = NEW.room_id)
        THEN
          PERFORM append_room_event(NEW.room_id, 'members.changed', '{}'::jsonb);
        END IF;
        RETURN NULL;
      END;
      $$ LANGUAGE plpgsql;

      CREATE TRIGGER room_members_queue_event_change
        AFTER INSERT OR UPDATE OR DELETE ON room_members
        FOR EACH ROW EXECUTE FUNCTION queue_public_member_change();
      DROP TRIGGER IF EXISTS a_room_event_member_signal_flush ON room_event_pending_changes;
      CREATE CONSTRAINT TRIGGER a_room_event_member_signal_flush
        AFTER INSERT ON room_event_pending_changes
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION flush_public_member_change();
    `,
  },
  {
    // A message ID names one immutable room aggregate. Rejecting room moves
    // prevents an upsert from leaving a stale projection in the old room.
    // Event retention uses wall-clock insertion time rather than the start of
    // a potentially long-running business transaction.
    id: '0005_message_room_immutability_and_event_clock',
    sql: `
      CREATE OR REPLACE FUNCTION reject_room_message_room_change()
      RETURNS TRIGGER AS $$
      BEGIN
        IF NEW.room_id IS DISTINCT FROM OLD.room_id THEN
          RAISE EXCEPTION 'room_messages.room_id is immutable for message %', OLD.id
            USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;

      DROP TRIGGER IF EXISTS room_messages_reject_room_change ON room_messages;
      CREATE TRIGGER room_messages_reject_room_change
        BEFORE UPDATE OF room_id ON room_messages
        FOR EACH ROW EXECUTE FUNCTION reject_room_message_room_change();

      ALTER TABLE room_events
        ALTER COLUMN created_at SET DEFAULT clock_timestamp();

      CREATE OR REPLACE FUNCTION append_room_event(
        target_room_id TEXT,
        target_event_type TEXT,
        target_payload JSONB
      ) RETURNS BIGINT AS $$
      DECLARE
        next_seq BIGINT;
      BEGIN
        INSERT INTO room_event_streams (room_id, head_seq, min_available_seq, updated_at)
        VALUES (target_room_id, 0, 1, clock_timestamp())
        ON CONFLICT (room_id) DO NOTHING;

        UPDATE room_event_streams
        SET head_seq = head_seq + 1,
          updated_at = clock_timestamp()
        WHERE room_id = target_room_id
        RETURNING head_seq INTO next_seq;

        INSERT INTO room_events (room_id, seq, event_type, schema_version, payload, created_at)
        VALUES (target_room_id, next_seq, target_event_type, 1, target_payload, clock_timestamp());

        PERFORM pg_notify(
          'room_event_committed',
          json_build_object('roomId', target_room_id, 'headSeq', next_seq)::text
        );
        RETURN next_seq;
      END;
      $$ LANGUAGE plpgsql;
    `,
  },
  {
    // Streaming ownership is a lease, not a hostname convention. A replacement
    // process can recover placeholders only after the previous owner's lease
    // expires, without touching streams still owned by another live instance.
    id: '0006_ai_stream_owner_leases',
    sql: `
      CREATE TABLE IF NOT EXISTS ai_stream_owner_leases (
        owner_id TEXT PRIMARY KEY,
        instance_id TEXT NOT NULL,
        last_heartbeat_at TIMESTAMPTZ NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_ai_stream_owner_leases_expiry
        ON ai_stream_owner_leases (expires_at);
    `,
  },
  {
    // A worker claim is a generation, not just a process name. Terminal writes
    // from an older generation cannot overwrite a replacement worker.
    id: '0007_ai_stream_fencing',
    sql: `
      ALTER TABLE room_messages
        ADD COLUMN IF NOT EXISTS ai_stream_fence BIGINT NOT NULL DEFAULT 0;
    `,
  },
  {
    // Stream ownership is internal concurrency metadata. Changing only the
    // owner/fence must not advance the public room-event sequence.
    id: '0008_ai_stream_internal_event_filter',
    sql: `

      CREATE OR REPLACE FUNCTION queue_room_event_entity_change()
      RETURNS TRIGGER AS $$
      DECLARE
        target_room_id TEXT;
        target_entity_id TEXT;
      BEGIN
        -- Stream ownership is internal concurrency metadata. Moving the lease
        -- must not advance the public room-event sequence by itself.
        IF TG_OP = 'UPDATE'
          AND TG_TABLE_NAME = 'room_messages'
          AND (to_jsonb(NEW) - ARRAY['ai_stream_owner_id', 'ai_stream_fence']::TEXT[])
            = (to_jsonb(OLD) - ARRAY['ai_stream_owner_id', 'ai_stream_fence']::TEXT[])
        THEN
          RETURN NEW;
        END IF;

        IF TG_OP = 'DELETE' THEN
          target_room_id := OLD.room_id;
          IF TG_TABLE_NAME = 'room_members' THEN
            target_entity_id := OLD.client_id;
          ELSE
            target_entity_id := OLD.id;
          END IF;
        ELSE
          target_room_id := NEW.room_id;
          IF TG_TABLE_NAME = 'room_members' THEN
            target_entity_id := NEW.client_id;
          ELSE
            target_entity_id := NEW.id;
          END IF;
        END IF;

        IF TG_TABLE_NAME = 'room_messages' THEN
          PERFORM enqueue_room_event_change(target_room_id, 'message', target_entity_id);
        ELSIF TG_TABLE_NAME = 'room_agent_turns' THEN
          PERFORM enqueue_room_event_change(target_room_id, 'agent_turn', target_entity_id);
        ELSIF TG_TABLE_NAME = 'room_members' THEN
          PERFORM enqueue_room_event_change(target_room_id, 'member', target_entity_id);
        END IF;

        IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `,
  },
  {
    // Ordinary chat AI runs are durable jobs in their own right. The run row
    // owns its request snapshot, execution generation, lease and staged
    // terminal result; the generic outbox is no longer a second job ledger.
    id: '0009_assistant_run_execution_aggregate',
    sql: `
      ALTER TABLE assistant_runs
        ADD COLUMN IF NOT EXISTS request_payload JSONB,
        ADD COLUMN IF NOT EXISTS terminal_payload JSONB,
        ADD COLUMN IF NOT EXISTS generation BIGINT NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS attempt INTEGER NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS available_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS lease_owner TEXT,
        ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ;

      UPDATE assistant_runs
      SET available_at = COALESCE(available_at, queued_at, created_at, clock_timestamp())
      WHERE available_at IS NULL;

      ALTER TABLE assistant_runs
        ALTER COLUMN available_at SET DEFAULT clock_timestamp(),
        ALTER COLUMN available_at SET NOT NULL;

      WITH legacy_requests AS (
        SELECT DISTINCT ON (aggregate_id)
          aggregate_id AS run_id,
          payload
        FROM outbox_events
        WHERE event_type = 'ai.run_requested'
          AND aggregate_type = 'assistant_run'
          AND jsonb_typeof(payload -> 'contextMessages') = 'array'
        ORDER BY aggregate_id, created_at DESC
      )
      UPDATE assistant_runs AS run
      SET request_payload = jsonb_build_object(
        'schemaVersion', 1,
        'model', jsonb_build_object(
          'id', run.model_id,
          'apiModel', run.api_model,
          'provider', run.provider,
          'label', run.model_id,
          'description', 'Model snapshot recovered from the legacy assistant run'
        ),
        'roleName', COALESCE(NULLIF(run.role_name, ''), 'AI Assistant'),
        'systemPrompt', COALESCE(
          run.system_prompt,
          'You are a helpful, creative, friendly assistant. Respond concisely and clearly.'
        ),
        'contextMessages', legacy.payload -> 'contextMessages'
      )
      FROM legacy_requests AS legacy
      WHERE run.id = legacy.run_id
        AND run.request_payload IS NULL
        AND run.status IN ('queued', 'running');

      WITH cancelled AS (
        UPDATE assistant_runs
        SET status = 'cancelled',
          error = CASE
            WHEN request_payload IS NULL
              THEN 'Legacy assistant run has no recoverable request snapshot'
            ELSE 'Legacy assistant run has no matching streaming AI placeholder'
          END,
          completed_at = clock_timestamp(),
          updated_at = clock_timestamp(),
          lease_owner = NULL,
          lease_expires_at = NULL
        WHERE status IN ('queued', 'running')
          AND (
            request_payload IS NULL
            OR NOT EXISTS (
              SELECT 1
              FROM room_messages AS message
              WHERE message.id = assistant_runs.ai_message_id
                AND message.room_id = assistant_runs.room_id
                AND message.message_type = 'ai'
                AND message.status = 'streaming'
            )
          )
        RETURNING room_id, ai_message_id
      )
      UPDATE room_messages AS message
      SET status = 'error',
        content = 'Response interrupted during the assistant worker upgrade.',
        timestamp = clock_timestamp(),
        updated_at = clock_timestamp(),
        is_error = TRUE,
        ai_stream_owner_id = NULL
      FROM cancelled
      WHERE message.room_id = cancelled.room_id
        AND message.id = cancelled.ai_message_id
        AND message.status = 'streaming';

      -- The old outbox worker represented an in-flight claim only in its own
      -- row. Once old processes are stopped, every recoverable legacy run must
      -- re-enter the new state machine through a fresh generation claim.
      UPDATE assistant_runs
      SET status = 'queued',
        lease_owner = NULL,
        lease_expires_at = NULL,
        available_at = clock_timestamp(),
        updated_at = clock_timestamp()
      WHERE status = 'running';

      -- The run itself is the durable execution and usage record. Preserve a
      -- versioned terminal after-image for legacy completed runs before the
      -- message foreign key is removed, so deleting chat history does not erase
      -- the provider result or its cost audit.
      UPDATE assistant_runs AS run
      SET terminal_payload = jsonb_strip_nulls(jsonb_build_object(
          'schemaVersion', 1,
          'outcome', run.status,
          'error', CASE WHEN run.status = 'error'
            THEN COALESCE(run.error, 'Legacy assistant run failed')
            ELSE NULL
          END,
          'metadata', COALESCE(run.metadata, '{}'::jsonb),
          'message', jsonb_strip_nulls(jsonb_build_object(
            'id', message.id,
            'clientId', message.client_id,
            'content', message.content,
            'roomId', message.room_id,
            'timestamp', message.timestamp,
            'updatedAt', message.updated_at,
            'messageType', message.message_type,
            'username', message.username,
            'avatar', message.avatar,
            'mimeType', message.mime_type,
            'status', run.status,
            'isError', CASE WHEN run.status = 'error' THEN TRUE ELSE message.is_error END,
            'aiModel', message.ai_model,
            'usage', message.usage,
            'cost', message.cost,
            'replyTo', message.reply_to,
            'uiPayload', message.ui_payload
          ))
        )),
        updated_at = clock_timestamp()
      FROM room_messages AS message
      WHERE run.ai_message_id = message.id
        AND run.room_id = message.room_id
        AND run.status IN ('complete', 'error')
        AND run.terminal_payload IS NULL;

      UPDATE outbox_events
      SET status = 'processed',
        processed_at = clock_timestamp(),
        locked_at = NULL,
        locked_by = NULL,
        last_error = 'Execution ownership migrated to assistant_runs by migration 0009',
        updated_at = clock_timestamp()
      WHERE event_type = 'ai.run_requested'
        AND aggregate_type = 'assistant_run'
        AND status IN ('pending', 'processing');

      ALTER TABLE assistant_runs DROP CONSTRAINT IF EXISTS assistant_runs_status_check;
      ALTER TABLE assistant_runs ADD CONSTRAINT assistant_runs_status_check
        CHECK (status IN ('queued', 'running', 'finalizing', 'complete', 'error', 'cancelled'));
      ALTER TABLE assistant_runs DROP CONSTRAINT IF EXISTS assistant_runs_generation_check;
      ALTER TABLE assistant_runs ADD CONSTRAINT assistant_runs_generation_check
        CHECK (generation >= 0 AND attempt >= 0);
      ALTER TABLE assistant_runs DROP CONSTRAINT IF EXISTS assistant_runs_active_payload_check;
      ALTER TABLE assistant_runs ADD CONSTRAINT assistant_runs_active_payload_check
        CHECK (status NOT IN ('queued', 'running', 'finalizing') OR request_payload IS NOT NULL);
      ALTER TABLE assistant_runs DROP CONSTRAINT IF EXISTS assistant_runs_terminal_stage_check;
      ALTER TABLE assistant_runs ADD CONSTRAINT assistant_runs_terminal_stage_check
        CHECK (status NOT IN ('finalizing', 'complete', 'error') OR terminal_payload IS NOT NULL);
      ALTER TABLE assistant_runs DROP CONSTRAINT IF EXISTS assistant_runs_lease_pair_check;
      ALTER TABLE assistant_runs ADD CONSTRAINT assistant_runs_lease_pair_check
        CHECK ((lease_owner IS NULL) = (lease_expires_at IS NULL));
      ALTER TABLE assistant_runs DROP CONSTRAINT IF EXISTS assistant_runs_execution_state_check;
      ALTER TABLE assistant_runs ADD CONSTRAINT assistant_runs_execution_state_check CHECK (
        (status = 'queued'
          AND lease_owner IS NULL
          AND terminal_payload IS NULL)
        OR (status = 'running'
          AND lease_owner IS NOT NULL
          AND terminal_payload IS NULL)
        OR (status = 'finalizing'
          AND terminal_payload IS NOT NULL)
        OR (status IN ('complete', 'error', 'cancelled')
          AND lease_owner IS NULL)
      );

      -- A message is a user-visible projection and may be deleted. The run is
      -- the execution and usage audit fact and must survive that delete.
      ALTER TABLE assistant_runs
        DROP CONSTRAINT IF EXISTS assistant_runs_ai_message_id_fkey;

      CREATE OR REPLACE FUNCTION validate_assistant_run_message_identity()
      RETURNS TRIGGER AS $$
      BEGIN
        IF NEW.status IN ('queued', 'running', 'finalizing') AND NOT EXISTS (
          SELECT 1
          FROM room_messages AS message
          WHERE message.id = NEW.ai_message_id
            AND message.room_id = NEW.room_id
            AND message.message_type = 'ai'
            AND message.status = 'streaming'
        ) THEN
          RAISE EXCEPTION 'active assistant run % must reference a streaming AI message in room %', NEW.id, NEW.room_id
            USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;

      DROP TRIGGER IF EXISTS assistant_runs_validate_message_identity ON assistant_runs;
      CREATE TRIGGER assistant_runs_validate_message_identity
        BEFORE INSERT OR UPDATE OF room_id, ai_message_id, status ON assistant_runs
        FOR EACH ROW EXECUTE FUNCTION validate_assistant_run_message_identity();

      CREATE OR REPLACE FUNCTION cancel_assistant_run_for_deleted_message()
      RETURNS TRIGGER AS $$
      BEGIN
        UPDATE assistant_runs
        SET status = 'cancelled',
          error = 'AI placeholder was deleted before the assistant run completed',
          completed_at = clock_timestamp(),
          lease_owner = NULL,
          lease_expires_at = NULL,
          updated_at = clock_timestamp()
        WHERE room_id = OLD.room_id
          AND ai_message_id = OLD.id
          AND status IN ('queued', 'running', 'finalizing');
        RETURN OLD;
      END;
      $$ LANGUAGE plpgsql;

      DROP TRIGGER IF EXISTS room_messages_cancel_assistant_run ON room_messages;
      CREATE TRIGGER room_messages_cancel_assistant_run
        AFTER DELETE ON room_messages
        FOR EACH ROW EXECUTE FUNCTION cancel_assistant_run_for_deleted_message();

      DROP INDEX IF EXISTS idx_assistant_runs_claim;
      CREATE INDEX idx_assistant_runs_claim
        ON assistant_runs (available_at, lease_expires_at, created_at)
        WHERE status IN ('queued', 'running', 'finalizing');

    `,
  },
  {
    // PostgreSQL and Redis cannot participate in one transaction. This narrow
    // outbox records only the intent to enqueue an assistant run; BullMQ owns
    // runtime scheduling while assistant_runs remains the business authority.
    id: '0010_assistant_run_bullmq_dispatch',
    sql: `
      CREATE TABLE IF NOT EXISTS task_dispatch_outbox (
        run_id TEXT PRIMARY KEY REFERENCES assistant_runs(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'pending'
          CHECK (status IN ('pending', 'processing', 'dispatched')),
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        available_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        locked_at TIMESTAMPTZ,
        locked_by TEXT,
        dispatched_at TIMESTAMPTZ,
        last_error TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        CONSTRAINT task_dispatch_lock_pair_check
          CHECK ((locked_at IS NULL) = (locked_by IS NULL)),
        CONSTRAINT task_dispatch_state_shape_check CHECK (
          (status = 'pending' AND locked_at IS NULL AND dispatched_at IS NULL)
          OR (status = 'processing' AND locked_at IS NOT NULL AND dispatched_at IS NULL)
          OR (status = 'dispatched' AND locked_at IS NULL AND dispatched_at IS NOT NULL)
        )
      );

      CREATE INDEX IF NOT EXISTS idx_task_dispatch_claim
        ON task_dispatch_outbox (available_at, created_at)
        WHERE status IN ('pending', 'processing');

      -- The migration is applied with the old embedded worker stopped. Any
      -- interrupted provider execution must re-enter through a new generation;
      -- a staged terminal payload is preserved and will only be projected.
      UPDATE assistant_runs
      SET status = CASE WHEN status = 'running' THEN 'queued' ELSE status END,
        lease_owner = NULL,
        lease_expires_at = NULL,
        available_at = clock_timestamp(),
        updated_at = clock_timestamp()
      WHERE status IN ('running', 'finalizing');

      INSERT INTO task_dispatch_outbox (run_id, status, available_at)
      SELECT id, 'pending', clock_timestamp()
      FROM assistant_runs
      WHERE status IN ('queued', 'finalizing')
      ON CONFLICT (run_id) DO NOTHING;

      CREATE OR REPLACE FUNCTION settle_terminal_assistant_run_dispatch()
      RETURNS TRIGGER AS $$
      BEGIN
        IF NEW.status IN ('complete', 'error', 'cancelled')
          AND OLD.status IS DISTINCT FROM NEW.status THEN
          UPDATE task_dispatch_outbox
          SET status = 'dispatched',
            locked_at = NULL,
            locked_by = NULL,
            dispatched_at = COALESCE(dispatched_at, clock_timestamp()),
            updated_at = clock_timestamp()
          WHERE run_id = NEW.id
            AND status <> 'dispatched';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;

      DROP TRIGGER IF EXISTS assistant_runs_settle_task_dispatch ON assistant_runs;
      CREATE TRIGGER assistant_runs_settle_task_dispatch
        AFTER UPDATE OF status ON assistant_runs
        FOR EACH ROW EXECUTE FUNCTION settle_terminal_assistant_run_dispatch();
    `,
  },
  {
    // A room lease only prevents concurrent starts when every durable write
    // also proves which lease generation produced it. Persist that claim on
    // the turn so stale App instances cannot append or finalize after takeover.
    id: '0011_code_agent_turn_fencing',
    sql: `
      ALTER TABLE room_agent_turns
        ADD COLUMN IF NOT EXISTS lease_owner TEXT,
        ADD COLUMN IF NOT EXISTS lease_fence BIGINT;

      UPDATE room_agent_turns AS turn
      SET lease_owner = lease.owner_id,
        lease_fence = lease.fence
      FROM code_agent_room_leases AS lease
      WHERE turn.room_id = lease.room_id
        AND turn.id = lease.turn_id
        AND turn.status = 'running'
        AND (turn.lease_owner IS NULL OR turn.lease_fence IS NULL);

      ALTER TABLE room_agent_turns
        DROP CONSTRAINT IF EXISTS room_agent_turns_lease_pair_check;
      ALTER TABLE room_agent_turns
        ADD CONSTRAINT room_agent_turns_lease_pair_check
        CHECK (
          (lease_owner IS NULL AND lease_fence IS NULL)
          OR (lease_owner IS NOT NULL AND lease_fence IS NOT NULL AND lease_fence > 0)
        );

      CREATE INDEX IF NOT EXISTS idx_room_agent_turns_active_claim
        ON room_agent_turns (room_id, id, lease_owner, lease_fence)
        WHERE status = 'running';
    `,
  },
  {
    // A completed Code Agent turn owns a selective workspace checkpoint and a
    // backend conversation boundary. The archive contains only files changed
    // by that turn; restore attempts are recorded separately for audit.
    id: '0012_code_agent_workspace_checkpoints',
    sql: `
      ALTER TABLE rooms
        ADD COLUMN IF NOT EXISTS code_agent_last_turn_id TEXT;

      ALTER TABLE room_agent_turns
        ADD COLUMN IF NOT EXISTS backend_session_id_before TEXT,
        ADD COLUMN IF NOT EXISTS backend_last_turn_id_before TEXT,
        ADD COLUMN IF NOT EXISTS backend_session_id_after TEXT,
        ADD COLUMN IF NOT EXISTS backend_turn_id_after TEXT,
        ADD COLUMN IF NOT EXISTS workspace_checkpoint JSONB;

      CREATE TABLE IF NOT EXISTS code_agent_checkpoint_restores (
        id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
        checkpoint_turn_id TEXT NOT NULL REFERENCES room_agent_turns(id) ON DELETE CASCADE,
        restored_by_client_id TEXT NOT NULL,
        backend_session_id_after TEXT,
        backend_last_turn_id_after TEXT,
        restored_paths JSONB NOT NULL,
        conflict_paths JSONB NOT NULL,
        unavailable_paths JSONB NOT NULL,
        restored_at TIMESTAMPTZ NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_code_agent_checkpoint_restores_room_time
        ON code_agent_checkpoint_restores (room_id, restored_at DESC);
    `,
  },
  {
    // Workspace history is a persistent DAG. Turn revisions are reversible
    // edges, while restore revisions create a new branch at the selected
    // before/after turn boundary and retain the abandoned head for audit.
    id: '0013_code_agent_workspace_revision_dag',
    sql: `
      ALTER TABLE room_agent_turns
        ADD COLUMN IF NOT EXISTS workspace_parent_revision_id TEXT,
        ADD COLUMN IF NOT EXISTS workspace_revision_id TEXT;

      CREATE TABLE IF NOT EXISTS code_agent_workspace_revisions (
        id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
        parent_revision_id TEXT,
        kind TEXT NOT NULL CHECK (kind IN ('root', 'turn', 'restore')),
        turn_id TEXT REFERENCES room_agent_turns(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED,
        restore_id TEXT REFERENCES code_agent_checkpoint_restores(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED,
        restored_from_revision_id TEXT,
        restore_target_revision_id TEXT,
        backend_session_id TEXT,
        backend_last_turn_id TEXT,
        traversable BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        UNIQUE (room_id, id)
      );

      ALTER TABLE code_agent_workspace_revisions
        ADD CONSTRAINT code_agent_workspace_revisions_parent_fk
        FOREIGN KEY (room_id, parent_revision_id)
        REFERENCES code_agent_workspace_revisions(room_id, id)
        DEFERRABLE INITIALLY DEFERRED;
      ALTER TABLE code_agent_workspace_revisions
        ADD CONSTRAINT code_agent_workspace_revisions_source_fk
        FOREIGN KEY (room_id, restored_from_revision_id)
        REFERENCES code_agent_workspace_revisions(room_id, id)
        DEFERRABLE INITIALLY DEFERRED;
      ALTER TABLE code_agent_workspace_revisions
        ADD CONSTRAINT code_agent_workspace_revisions_target_fk
        FOREIGN KEY (room_id, restore_target_revision_id)
        REFERENCES code_agent_workspace_revisions(room_id, id)
        DEFERRABLE INITIALLY DEFERRED;

      ALTER TABLE rooms
        ADD COLUMN IF NOT EXISTS code_agent_workspace_revision_id TEXT;
      ALTER TABLE rooms
        ADD CONSTRAINT rooms_code_agent_workspace_revision_fk
        FOREIGN KEY (code_agent_workspace_revision_id)
        REFERENCES code_agent_workspace_revisions(id)
        ON DELETE SET NULL
        DEFERRABLE INITIALLY DEFERRED;

      ALTER TABLE room_agent_turns
        ADD CONSTRAINT room_agent_turns_workspace_parent_revision_fk
        FOREIGN KEY (workspace_parent_revision_id)
        REFERENCES code_agent_workspace_revisions(id)
        ON DELETE SET NULL
        DEFERRABLE INITIALLY DEFERRED;
      ALTER TABLE room_agent_turns
        ADD CONSTRAINT room_agent_turns_workspace_revision_fk
        FOREIGN KEY (workspace_revision_id)
        REFERENCES code_agent_workspace_revisions(id)
        ON DELETE SET NULL
        DEFERRABLE INITIALLY DEFERRED;

      ALTER TABLE code_agent_checkpoint_restores
        ADD COLUMN IF NOT EXISTS source_revision_id TEXT,
        ADD COLUMN IF NOT EXISTS target_revision_id TEXT,
        ADD COLUMN IF NOT EXISTS result_revision_id TEXT,
        ADD COLUMN IF NOT EXISTS target_boundary TEXT NOT NULL DEFAULT 'before';

      ALTER TABLE code_agent_checkpoint_restores
        ADD CONSTRAINT code_agent_checkpoint_restores_target_boundary_check
        CHECK (target_boundary IN ('before', 'after'));

      CREATE UNIQUE INDEX IF NOT EXISTS idx_code_agent_workspace_revisions_turn
        ON code_agent_workspace_revisions (room_id, turn_id)
        WHERE turn_id IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_code_agent_workspace_revisions_restore
        ON code_agent_workspace_revisions (room_id, restore_id)
        WHERE restore_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_code_agent_workspace_revisions_parent
        ON code_agent_workspace_revisions (room_id, parent_revision_id);
      CREATE INDEX IF NOT EXISTS idx_code_agent_workspace_revisions_time
        ON code_agent_workspace_revisions (room_id, created_at DESC);

      DO $$
      DECLARE
        room_record RECORD;
        event_record RECORD;
        current_revision_id TEXT;
        root_revision_id TEXT;
        next_revision_id TEXT;
        target_revision_value TEXT;
        checkpoint_revision_id TEXT;
        restore_is_exact BOOLEAN;
      BEGIN
        FOR room_record IN
          SELECT room.id, room.created_at
          FROM rooms AS room
          WHERE room.type = 'codeAgent'
             OR EXISTS (
               SELECT 1 FROM room_agent_turns AS turn
               WHERE turn.room_id = room.id AND turn.backend = 'codex-app-server'
             )
          ORDER BY room.id
        LOOP
          root_revision_id := 'root:' || room_record.id;
          INSERT INTO code_agent_workspace_revisions (
            id, room_id, kind, traversable, created_at
          ) VALUES (
            root_revision_id, room_record.id, 'root', TRUE, room_record.created_at
          ) ON CONFLICT (id) DO NOTHING;
          current_revision_id := root_revision_id;

          FOR event_record IN
            SELECT event_kind, event_id, event_at
            FROM (
              SELECT 'turn'::TEXT AS event_kind,
                turn.id AS event_id,
                COALESCE(turn.completed_at, turn.updated_at) AS event_at
              FROM room_agent_turns AS turn
              WHERE turn.room_id = room_record.id
                AND turn.backend = 'codex-app-server'
              UNION ALL
              SELECT 'restore'::TEXT AS event_kind,
                restore.id AS event_id,
                restore.restored_at AS event_at
              FROM code_agent_checkpoint_restores AS restore
              WHERE restore.room_id = room_record.id
            ) AS history
            ORDER BY event_at, CASE event_kind WHEN 'turn' THEN 0 ELSE 1 END, event_id
          LOOP
            IF event_record.event_kind = 'turn' THEN
              next_revision_id := 'turn:' || event_record.event_id;
              INSERT INTO code_agent_workspace_revisions (
                id, room_id, parent_revision_id, kind, turn_id,
                backend_session_id, backend_last_turn_id, traversable, created_at
              )
              SELECT next_revision_id,
                turn.room_id,
                current_revision_id,
                'turn',
                turn.id,
                turn.backend_session_id_after,
                turn.backend_turn_id_after,
                COALESCE(turn.workspace_checkpoint->>'status' = 'ready', FALSE)
                  AND jsonb_typeof(turn.workspace_checkpoint->'manifest') = 'object'
                  AND CASE
                    WHEN jsonb_typeof(turn.workspace_checkpoint->'manifest'->'files') = 'array' THEN
                      (
                        jsonb_array_length(turn.workspace_checkpoint->'manifest'->'files') = 0
                        OR COALESCE(turn.workspace_checkpoint->>'objectKey', '') <> ''
                      )
                      AND NOT EXISTS (
                        SELECT 1
                        FROM jsonb_array_elements(turn.workspace_checkpoint->'manifest'->'files') AS file
                        WHERE COALESCE((file->>'restorable')::boolean, FALSE) = FALSE
                      )
                    ELSE FALSE
                  END,
                event_record.event_at
              FROM room_agent_turns AS turn
              WHERE turn.id = event_record.event_id
              ON CONFLICT (id) DO NOTHING;

              UPDATE room_agent_turns
              SET workspace_parent_revision_id = current_revision_id,
                workspace_revision_id = next_revision_id
              WHERE id = event_record.event_id;
              current_revision_id := next_revision_id;
            ELSE
              SELECT turn.workspace_parent_revision_id,
                turn.workspace_revision_id
              INTO target_revision_value, checkpoint_revision_id
              FROM code_agent_checkpoint_restores AS restore
              JOIN room_agent_turns AS turn ON turn.id = restore.checkpoint_turn_id
              WHERE restore.id = event_record.event_id;

              IF target_revision_value IS NULL OR checkpoint_revision_id IS NULL THEN
                CONTINUE;
              END IF;

              SELECT current_revision_id = checkpoint_revision_id
                AND jsonb_array_length(COALESCE(restore.conflict_paths, '[]'::jsonb)) = 0
                AND jsonb_array_length(COALESCE(restore.unavailable_paths, '[]'::jsonb)) = 0
              INTO restore_is_exact
              FROM code_agent_checkpoint_restores AS restore
              WHERE restore.id = event_record.event_id;

              next_revision_id := 'restore:' || event_record.event_id;
              INSERT INTO code_agent_workspace_revisions (
                id, room_id, parent_revision_id, kind, restore_id,
                restored_from_revision_id, restore_target_revision_id,
                backend_session_id, backend_last_turn_id, traversable, created_at
              )
              SELECT next_revision_id,
                restore.room_id,
                CASE WHEN restore_is_exact THEN target_revision_value ELSE current_revision_id END,
                'restore',
                restore.id,
                current_revision_id,
                target_revision_value,
                restore.backend_session_id_after,
                restore.backend_last_turn_id_after,
                restore_is_exact,
                restore.restored_at
              FROM code_agent_checkpoint_restores AS restore
              WHERE restore.id = event_record.event_id
              ON CONFLICT (id) DO NOTHING;

              UPDATE code_agent_checkpoint_restores
              SET source_revision_id = current_revision_id,
                target_revision_id = target_revision_value,
                result_revision_id = next_revision_id
              WHERE id = event_record.event_id;
              current_revision_id := next_revision_id;
            END IF;
          END LOOP;

          UPDATE rooms
          SET code_agent_workspace_revision_id = current_revision_id
          WHERE id = room_record.id;
        END LOOP;
      END;
      $$;
    `,
  },
  {
    // Accounts are the durable billing/scheduling principal. Password users
    // are upgraded from client-only credentials, while anonymous clients stay
    // in the guest service class until they create an account.
    id: '0014_account_memberships_and_ai_scheduling',
    sql: `
      ALTER TABLE account_identities
        DROP CONSTRAINT IF EXISTS account_identities_provider_check;
      ALTER TABLE account_identities
        ADD CONSTRAINT account_identities_provider_check
        CHECK (provider IN ('google', 'password'));

      CREATE UNIQUE INDEX IF NOT EXISTS idx_account_identities_one_per_provider
        ON account_identities (account_id, provider);

      INSERT INTO accounts (
        id,
        primary_client_id,
        created_at,
        updated_at,
        last_login_at
      )
      SELECT
        'password:' || password.client_id,
        password.client_id,
        password.created_at,
        password.updated_at,
        password.updated_at
      FROM client_passwords AS password
      LEFT JOIN client_account_links AS link
        ON link.client_id = password.client_id
      WHERE link.client_id IS NULL
      ON CONFLICT (primary_client_id) DO NOTHING;

      INSERT INTO client_account_links (client_id, account_id, linked_at)
      SELECT account.primary_client_id, account.id, account.created_at
      FROM accounts AS account
      LEFT JOIN client_account_links AS link
        ON link.client_id = account.primary_client_id
      WHERE link.client_id IS NULL
      ON CONFLICT (client_id) DO NOTHING;

      INSERT INTO account_identities (
        account_id,
        provider,
        provider_subject,
        created_at,
        updated_at
      )
      SELECT
        link.account_id,
        'password',
        password.client_id,
        password.created_at,
        password.updated_at
      FROM client_passwords AS password
      JOIN client_account_links AS link
        ON link.client_id = password.client_id
      ON CONFLICT (provider, provider_subject) DO NOTHING;

      CREATE TABLE IF NOT EXISTS account_memberships (
        account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
        tier TEXT NOT NULL DEFAULT 'free'
          CHECK (tier IN ('free', 'pro', 'priority')),
        status TEXT NOT NULL DEFAULT 'active'
          CHECK (status IN ('active', 'past_due', 'cancelled')),
        priority_override INTEGER
          CHECK (priority_override IS NULL OR priority_override BETWEEN 1 AND 2097152),
        current_period_start TIMESTAMPTZ,
        current_period_end TIMESTAMPTZ,
        external_provider TEXT,
        external_customer_id TEXT,
        external_subscription_id TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        CHECK (
          current_period_start IS NULL
          OR current_period_end IS NULL
          OR current_period_end > current_period_start
        )
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_account_memberships_external_subscription
        ON account_memberships (external_provider, external_subscription_id)
        WHERE external_provider IS NOT NULL AND external_subscription_id IS NOT NULL;

      CREATE TABLE IF NOT EXISTS account_credit_balances (
        account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
        available_usd NUMERIC(18, 9) NOT NULL DEFAULT 0
          CHECK (available_usd >= 0),
        lifetime_usage_usd NUMERIC(18, 9) NOT NULL DEFAULT 0
          CHECK (lifetime_usage_usd >= 0),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
      );

      CREATE TABLE IF NOT EXISTS account_credit_ledger (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        kind TEXT NOT NULL
          CHECK (kind IN ('grant', 'adjustment', 'refund', 'expiration')),
        amount_usd NUMERIC(18, 9) NOT NULL CHECK (amount_usd <> 0),
        balance_after_usd NUMERIC(18, 9) NOT NULL CHECK (balance_after_usd >= 0),
        idempotency_key TEXT NOT NULL UNIQUE,
        note TEXT,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
      );

      CREATE INDEX IF NOT EXISTS idx_account_credit_ledger_account_created
        ON account_credit_ledger (account_id, created_at DESC);

      INSERT INTO account_memberships (account_id)
      SELECT id FROM accounts
      ON CONFLICT (account_id) DO NOTHING;

      INSERT INTO account_credit_balances (account_id)
      SELECT id FROM accounts
      ON CONFLICT (account_id) DO NOTHING;

      ALTER TABLE assistant_runs
        ADD COLUMN IF NOT EXISTS billing_account_id TEXT
          REFERENCES accounts(id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS membership_tier TEXT NOT NULL DEFAULT 'guest',
        ADD COLUMN IF NOT EXISTS credit_state TEXT NOT NULL DEFAULT 'none',
        ADD COLUMN IF NOT EXISTS queue_priority INTEGER NOT NULL DEFAULT 100,
        ADD COLUMN IF NOT EXISTS charged_cost_usd NUMERIC(18, 9) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS credit_applied_usd NUMERIC(18, 9) NOT NULL DEFAULT 0;

      ALTER TABLE assistant_runs
        DROP CONSTRAINT IF EXISTS assistant_runs_membership_tier_check;
      ALTER TABLE assistant_runs
        ADD CONSTRAINT assistant_runs_membership_tier_check
        CHECK (membership_tier IN ('guest', 'free', 'pro', 'priority'));
      ALTER TABLE assistant_runs
        DROP CONSTRAINT IF EXISTS assistant_runs_credit_state_check;
      ALTER TABLE assistant_runs
        ADD CONSTRAINT assistant_runs_credit_state_check
        CHECK (credit_state IN ('none', 'available', 'exhausted'));
      ALTER TABLE assistant_runs
        DROP CONSTRAINT IF EXISTS assistant_runs_queue_priority_check;
      ALTER TABLE assistant_runs
        ADD CONSTRAINT assistant_runs_queue_priority_check
        CHECK (queue_priority BETWEEN 1 AND 2097152);
      ALTER TABLE assistant_runs
        DROP CONSTRAINT IF EXISTS assistant_runs_accounting_check;
      ALTER TABLE assistant_runs
        ADD CONSTRAINT assistant_runs_accounting_check
        CHECK (
          charged_cost_usd >= 0
          AND credit_applied_usd >= 0
          AND credit_applied_usd <= charged_cost_usd
        );

      CREATE INDEX IF NOT EXISTS idx_assistant_runs_billing_account_created
        ON assistant_runs (billing_account_id, created_at DESC)
        WHERE billing_account_id IS NOT NULL;

      CREATE TABLE IF NOT EXISTS account_ai_usage_events (
        -- Keep billing audit rows after a room and its assistant runs are
        -- deleted. Globally unique run IDs remain the idempotency key.
        assistant_run_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        cost_usd NUMERIC(18, 9) NOT NULL CHECK (cost_usd >= 0),
        credit_applied_usd NUMERIC(18, 9) NOT NULL
          CHECK (credit_applied_usd >= 0 AND credit_applied_usd <= cost_usd),
        membership_tier TEXT NOT NULL
          CHECK (membership_tier IN ('free', 'pro', 'priority')),
        provider TEXT NOT NULL,
        model_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
      );

      CREATE INDEX IF NOT EXISTS idx_account_ai_usage_events_account_created
        ON account_ai_usage_events (account_id, created_at DESC);

      ALTER TABLE task_dispatch_outbox
        ADD COLUMN IF NOT EXISTS queue_priority INTEGER NOT NULL DEFAULT 100;
      ALTER TABLE task_dispatch_outbox
        DROP CONSTRAINT IF EXISTS task_dispatch_outbox_queue_priority_check;
      ALTER TABLE task_dispatch_outbox
        ADD CONSTRAINT task_dispatch_outbox_queue_priority_check
        CHECK (queue_priority BETWEEN 1 AND 2097152);

      UPDATE assistant_runs AS run
      SET billing_account_id = link.account_id,
        membership_tier = CASE
          WHEN membership.status = 'active' THEN membership.tier
          ELSE 'free'
        END,
        credit_state = CASE
          WHEN balance.available_usd > 0 THEN 'available'
          ELSE 'exhausted'
        END,
        queue_priority = CASE
          WHEN membership.priority_override IS NOT NULL THEN membership.priority_override
          WHEN membership.status <> 'active' OR membership.tier = 'free'
            THEN CASE WHEN balance.available_usd > 0 THEN 60 ELSE 80 END
          WHEN membership.tier = 'pro'
            THEN CASE WHEN balance.available_usd > 0 THEN 20 ELSE 40 END
          ELSE CASE WHEN balance.available_usd > 0 THEN 1 ELSE 10 END
        END
      FROM client_account_links AS link
      JOIN account_memberships AS membership
        ON membership.account_id = link.account_id
      JOIN account_credit_balances AS balance
        ON balance.account_id = link.account_id
      WHERE link.client_id = run.requested_by_client_id
        AND run.status IN ('queued', 'running', 'finalizing');

      UPDATE task_dispatch_outbox AS dispatch
      SET queue_priority = run.queue_priority
      FROM assistant_runs AS run
      WHERE run.id = dispatch.run_id;

      DROP INDEX IF EXISTS idx_task_dispatch_claim;
      CREATE INDEX idx_task_dispatch_claim
        ON task_dispatch_outbox (queue_priority, available_at, created_at)
        WHERE status IN ('pending', 'processing');
    `,
  },
  {
    // Generalize account usage audit rows beyond ordinary assistant runs so
    // every provider-backed model gateway request participates in the same
    // credit balance and lifetime-usage ledger.
    id: '0015_account_usage_sources',
    sql: `
      ALTER TABLE account_ai_usage_events
        ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'assistant_run',
        ADD COLUMN IF NOT EXISTS room_id TEXT,
        ADD COLUMN IF NOT EXISTS turn_id TEXT,
        ADD COLUMN IF NOT EXISTS message_id TEXT;

      ALTER TABLE account_ai_usage_events
        DROP CONSTRAINT IF EXISTS account_ai_usage_events_source_check;
      ALTER TABLE account_ai_usage_events
        ADD CONSTRAINT account_ai_usage_events_source_check
        CHECK (source IN ('assistant_run', 'code_agent_gateway'));

      UPDATE account_ai_usage_events AS usage
      SET room_id = run.room_id,
        message_id = run.ai_message_id
      FROM assistant_runs AS run
      WHERE usage.assistant_run_id = run.id
        AND usage.source = 'assistant_run'
        AND (usage.room_id IS NULL OR usage.message_id IS NULL);

      CREATE INDEX IF NOT EXISTS idx_account_ai_usage_events_source_created
        ON account_ai_usage_events (source, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_account_ai_usage_events_turn
        ON account_ai_usage_events (turn_id, created_at)
        WHERE turn_id IS NOT NULL;
    `,
  },
  {
    // Account sessions are bounded credentials. Reconcile legacy token links,
    // revoke orphaned account tokens, and ensure every account-backed token has
    // both referential integrity and an expiry.
    id: '0016_expiring_account_auth_sessions',
    sql: `
      UPDATE client_auth_tokens AS token
      SET account_id = link.account_id
      FROM client_account_links AS link
      WHERE link.client_id = token.client_id
        AND token.account_id IS DISTINCT FROM link.account_id;

      DELETE FROM client_auth_tokens AS token
      WHERE token.account_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1
          FROM accounts
          WHERE accounts.id = token.account_id
        );

      UPDATE client_auth_tokens
      SET expires_at = GREATEST(last_used_at, created_at, clock_timestamp())
        + INTERVAL '30 days'
      WHERE account_id IS NOT NULL
        AND expires_at IS NULL;

      ALTER TABLE client_auth_tokens
        DROP CONSTRAINT IF EXISTS client_auth_tokens_account_expiry_check;
      ALTER TABLE client_auth_tokens
        ADD CONSTRAINT client_auth_tokens_account_expiry_check
        CHECK (account_id IS NULL OR expires_at IS NOT NULL);

      ALTER TABLE client_auth_tokens
        DROP CONSTRAINT IF EXISTS client_auth_tokens_account_id_fkey;
      ALTER TABLE client_auth_tokens
        ADD CONSTRAINT client_auth_tokens_account_id_fkey
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
        NOT VALID;
      ALTER TABLE client_auth_tokens
        VALIDATE CONSTRAINT client_auth_tokens_account_id_fkey;

      CREATE INDEX IF NOT EXISTS idx_client_auth_tokens_expiry
        ON client_auth_tokens (expires_at)
        WHERE expires_at IS NOT NULL;
    `,
  },
  {
    // Membership providers deliver retries and may combine a tier transition
    // with a credit grant. Persist one immutable idempotency/audit event so the
    // entire change can commit atomically.
    id: '0017_account_membership_events',
    sql: `
      CREATE TABLE IF NOT EXISTS account_membership_events (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        idempotency_key TEXT NOT NULL UNIQUE,
        request_fingerprint TEXT NOT NULL,
        tier TEXT NOT NULL CHECK (tier IN ('free', 'pro', 'priority')),
        status TEXT NOT NULL CHECK (status IN ('active', 'past_due', 'cancelled')),
        credit_grant_usd NUMERIC(18, 9) NOT NULL DEFAULT 0
          CHECK (credit_grant_usd >= 0),
        entitlement_snapshot JSONB NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
      );

      CREATE INDEX IF NOT EXISTS idx_account_membership_events_account_created
        ON account_membership_events (account_id, created_at DESC);
    `,
  },
  {
    // The initial schema was already recorded in production before OpenCode
    // and Hermes support existed. Keep that migration immutable and widen the
    // two backend constraints only through this ordered migration.
    id: '0018_expand_code_agent_backends',
    sql: `
      ALTER TABLE rooms
        DROP CONSTRAINT IF EXISTS rooms_code_agent_backend_check;
      ALTER TABLE rooms
        ADD CONSTRAINT rooms_code_agent_backend_check
        CHECK (code_agent_backend IS NULL OR code_agent_backend IN (
          'code-agent', 'codex', 'codex-app-server', 'opencode', 'hermes-agent'
        ));

      ALTER TABLE room_agent_turns
        DROP CONSTRAINT IF EXISTS room_agent_turns_backend_check;
      ALTER TABLE room_agent_turns
        ADD CONSTRAINT room_agent_turns_backend_check
        CHECK (backend IN (
          'code-agent', 'codex', 'codex-app-server', 'opencode', 'hermes-agent'
        ));
    `,
  },
  {
    // Platform authorization belongs to durable account state. A role row can
    // be granted or revoked without rotating deployment secrets or restarting
    // the App, and every change leaves an immutable audit event.
    id: '0019_account_roles',
    sql: `
      CREATE TABLE IF NOT EXISTS account_roles (
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('admin')),
        granted_by_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
        granted_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (account_id, role)
      );

      CREATE TABLE IF NOT EXISTS account_role_events (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('admin')),
        action TEXT NOT NULL CHECK (action IN ('grant', 'revoke')),
        actor_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
      );

      CREATE INDEX IF NOT EXISTS idx_account_role_events_account_created
        ON account_role_events (account_id, created_at DESC);
    `,
  },
  {
    // Identity unlinking removes the mutable provider row, so keep a separate
    // immutable account-scoped audit record for security review and support.
    id: '0020_account_identity_events',
    sql: `
      CREATE TABLE IF NOT EXISTS account_identity_events (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        provider TEXT NOT NULL CHECK (provider IN ('google')),
        action TEXT NOT NULL CHECK (action IN ('disconnect')),
        actor_client_id TEXT NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
      );

      CREATE INDEX IF NOT EXISTS idx_account_identity_events_account_created
        ON account_identity_events (account_id, created_at DESC);
    `,
  },
  {
    // Free account allowances are a non-rollover monthly bucket. Keep that
    // bucket separate from purchased/manual credits so month rollover never
    // expires unrelated balance, and use the existing ledger for its audit.
    id: '0021_monthly_free_credits',
    sql: `
      ALTER TABLE account_credit_balances
        ADD COLUMN IF NOT EXISTS monthly_credit_period_start DATE,
        ADD COLUMN IF NOT EXISTS monthly_credit_granted_usd NUMERIC(18, 9) NOT NULL DEFAULT 0
          CHECK (monthly_credit_granted_usd >= 0),
        ADD COLUMN IF NOT EXISTS monthly_credit_remaining_usd NUMERIC(18, 9) NOT NULL DEFAULT 0
          CHECK (monthly_credit_remaining_usd >= 0);

      ALTER TABLE account_credit_balances
        ADD CONSTRAINT account_credit_monthly_remaining_check
        CHECK (monthly_credit_remaining_usd <= monthly_credit_granted_usd);
    `,
  },
  {
    // Provider settlements are independent of account billing. This ledger is
    // the idempotency authority for room cost, including failed turns, late
    // responses, and clients that are not linked to an account.
    id: '0022_room_ai_usage_events',
    sql: `
      CREATE TABLE IF NOT EXISTS room_ai_usage_events (
        id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
        turn_id TEXT NOT NULL,
        cost_usd NUMERIC(18, 9) NOT NULL CHECK (cost_usd > 0),
        provider TEXT NOT NULL,
        model_id TEXT NOT NULL,
        prompt_tokens BIGINT NOT NULL CHECK (prompt_tokens >= 0),
        completion_tokens BIGINT NOT NULL CHECK (completion_tokens >= 0),
        total_tokens BIGINT NOT NULL CHECK (total_tokens >= 0),
        cached_prompt_tokens BIGINT NOT NULL DEFAULT 0 CHECK (cached_prompt_tokens >= 0),
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
      );

      CREATE INDEX IF NOT EXISTS idx_room_ai_usage_events_room_created
        ON room_ai_usage_events (room_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_room_ai_usage_events_turn_created
        ON room_ai_usage_events (turn_id, created_at);

      WITH inserted_failed_acp_usage AS (
        INSERT INTO room_ai_usage_events (
          id, room_id, turn_id, cost_usd, provider, model_id,
          prompt_tokens, completion_tokens, total_tokens, cached_prompt_tokens, created_at
        )
        SELECT usage.assistant_run_id,
          usage.room_id,
          usage.turn_id,
          usage.cost_usd,
          usage.provider,
          usage.model_id,
          0, 0, 0, 0,
          usage.created_at
        FROM account_ai_usage_events AS usage
        JOIN room_agent_turns AS turn
          ON turn.id = usage.turn_id
          AND turn.room_id = usage.room_id
        WHERE usage.source = 'code_agent_gateway'
          AND usage.room_id IS NOT NULL
          AND usage.turn_id IS NOT NULL
          AND turn.status IN ('error', 'cancelled')
          AND turn.backend IN ('opencode', 'hermes-agent')
        ON CONFLICT (id) DO NOTHING
        RETURNING room_id, cost_usd
      ), failed_acp_totals AS (
        SELECT room_id, SUM(cost_usd) AS total_usd
        FROM inserted_failed_acp_usage
        GROUP BY room_id
      )
      INSERT INTO room_ai_cost_totals (room_id, total_usd, updated_at)
      SELECT room_id, total_usd, clock_timestamp()
      FROM failed_acp_totals
      ON CONFLICT (room_id) DO UPDATE SET
        total_usd = room_ai_cost_totals.total_usd + EXCLUDED.total_usd,
        updated_at = clock_timestamp();
    `,
  },
  {
    // Position is the immutable public message order. Enrich only newly
    // captured V1 after-images; retained V1 events stay byte-for-byte intact
    // and the application decoder keeps accepting their missing position.
    id: '0023_room_event_message_positions',
    sql: `
      CREATE OR REPLACE FUNCTION attach_room_message_positions_to_event()
      RETURNS TRIGGER AS $$
      BEGIN
        IF NEW.schema_version = 1 AND NEW.event_type = 'messages.upserted' THEN
          NEW.payload := jsonb_set(
            NEW.payload,
            '{messageRows}',
            COALESCE(
              (
                SELECT jsonb_agg(
                  CASE
                    WHEN message_row.position IS NULL THEN element.message_row
                    ELSE element.message_row || jsonb_build_object('position', message_row.position)
                  END
                  ORDER BY element.ordinality
                )
                FROM jsonb_array_elements(
                  COALESCE(NEW.payload->'messageRows', '[]'::jsonb)
                ) WITH ORDINALITY AS element(message_row, ordinality)
                LEFT JOIN room_messages AS message_row
                  ON message_row.room_id = NEW.room_id
                  AND message_row.id = element.message_row->>'id'
              ),
              '[]'::jsonb
            ),
            FALSE
          );
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;

      DROP TRIGGER IF EXISTS room_events_attach_message_positions ON room_events;
      CREATE TRIGGER room_events_attach_message_positions
        BEFORE INSERT ON room_events
        FOR EACH ROW EXECUTE FUNCTION attach_room_message_positions_to_event();
    `,
  },
  {
    // Reactions are durable per-client message state. Keep retained V1 events
    // immutable, and enrich only newly captured message after-images so room
    // event replay carries the same state as a fresh snapshot.
    id: '0024_message_reactions',
    sql: `
      ALTER TABLE room_messages
        ADD COLUMN IF NOT EXISTS reactions JSONB NOT NULL DEFAULT '[]'::jsonb;

      ALTER TABLE room_messages DROP CONSTRAINT IF EXISTS room_messages_reactions_array_check;
      ALTER TABLE room_messages ADD CONSTRAINT room_messages_reactions_array_check
        CHECK (jsonb_typeof(reactions) = 'array');

      CREATE OR REPLACE FUNCTION attach_room_message_reactions_to_event()
      RETURNS TRIGGER AS $$
      BEGIN
        IF NEW.schema_version = 1 AND NEW.event_type = 'messages.upserted' THEN
          NEW.payload := jsonb_set(
            NEW.payload,
            '{messageRows}',
            COALESCE(
              (
                SELECT jsonb_agg(
                  element.message_row || jsonb_build_object(
                    'reactions', COALESCE(message_row.reactions, '[]'::jsonb)
                  )
                  ORDER BY element.ordinality
                )
                FROM jsonb_array_elements(
                  COALESCE(NEW.payload->'messageRows', '[]'::jsonb)
                ) WITH ORDINALITY AS element(message_row, ordinality)
                LEFT JOIN room_messages AS message_row
                  ON message_row.room_id = NEW.room_id
                  AND message_row.id = element.message_row->>'id'
              ),
              '[]'::jsonb
            ),
            FALSE
          );
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;

      DROP TRIGGER IF EXISTS room_events_attach_message_reactions ON room_events;
      CREATE TRIGGER room_events_attach_message_reactions
        BEFORE INSERT ON room_events
        FOR EACH ROW EXECUTE FUNCTION attach_room_message_reactions_to_event();
    `,
  },
  {
    // A durable attempt generation prevents an older device-auth process from
    // reviving credentials after a disconnect or a newer cross-instance login.
    id: '0025_codex_device_auth_attempt_generation',
    sql: `
      ALTER TABLE codex_connections
        ADD COLUMN IF NOT EXISTS device_auth_restore_status TEXT;

      ALTER TABLE codex_connections
        DROP CONSTRAINT IF EXISTS codex_connections_device_auth_restore_status_check;
      ALTER TABLE codex_connections
        ADD CONSTRAINT codex_connections_device_auth_restore_status_check
        CHECK (
          device_auth_restore_status IS NULL
          OR device_auth_restore_status IN ('connected', 'reauth_required', 'disconnected')
        );
    `,
  },
  {
    // Redis presence is intentionally rebuildable. Keep a separate append-only
    // audit trail for authenticated Socket.IO session starts and ends.
    id: '0026_client_presence_events',
    sql: `
      CREATE TABLE IF NOT EXISTS client_presence_events (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL,
        socket_id TEXT NOT NULL,
        browser_instance_id TEXT,
        action TEXT NOT NULL CHECK (action IN ('online', 'offline')),
        reason TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
      );

      CREATE INDEX IF NOT EXISTS idx_client_presence_events_client_created
        ON client_presence_events (client_id, created_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_client_presence_events_created
        ON client_presence_events (created_at DESC, id DESC);
    `,
  },
  {
    id: '0028_room_notification_preferences',
    sql: `
      CREATE TABLE IF NOT EXISTS room_notification_preferences (
        room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
        client_id TEXT NOT NULL,
        muted BOOLEAN NOT NULL DEFAULT TRUE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (room_id, client_id),
        FOREIGN KEY (room_id, client_id)
          REFERENCES room_members(room_id, client_id)
          ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_room_notification_preferences_muted
        ON room_notification_preferences (room_id, client_id)
        WHERE muted = TRUE;
    `,
  },
  {
    id: '0029_room_member_nicknames',
    sql: `
      ALTER TABLE room_members
        ADD COLUMN IF NOT EXISTS nickname TEXT;
    `,
  },
  {
    id: '0030_membership_credit_overdraft',
    sql: `
      ALTER TABLE account_ai_usage_events DROP CONSTRAINT account_ai_usage_events_source_check;
      ALTER TABLE account_ai_usage_events ADD CONSTRAINT account_ai_usage_events_source_check
        CHECK (source IN ('assistant_run', 'code_agent_gateway', 'ai_role_draft'));
      ALTER TABLE account_credit_balances
        DROP CONSTRAINT account_credit_balances_available_usd_check;
      ALTER TABLE account_credit_balances
        ADD CONSTRAINT account_credit_balances_available_usd_check CHECK (available_usd >= -5);
      ALTER TABLE account_credit_ledger
        DROP CONSTRAINT account_credit_ledger_balance_after_usd_check;
      ALTER TABLE account_credit_ledger
        ADD CONSTRAINT account_credit_ledger_balance_after_usd_check CHECK (balance_after_usd >= -5);
    `,
  },
  {
    id: '0031_guest_ai_credits',
    sql: `
      CREATE TABLE guest_credit_balances (
        client_id TEXT PRIMARY KEY,
        available_usd NUMERIC(18, 9) NOT NULL DEFAULT 0 CHECK (available_usd >= -5),
        lifetime_usage_usd NUMERIC(18, 9) NOT NULL DEFAULT 0 CHECK (lifetime_usage_usd >= 0),
        monthly_credit_period_start DATE,
        monthly_credit_remaining_usd NUMERIC(18, 9) NOT NULL DEFAULT 0 CHECK (monthly_credit_remaining_usd >= 0),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
      );
      CREATE TABLE guest_ai_usage_events (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES guest_credit_balances(client_id),
        cost_usd NUMERIC(18, 9) NOT NULL CHECK (cost_usd > 0),
        credit_applied_usd NUMERIC(18, 9) NOT NULL CHECK (credit_applied_usd >= 0),
        provider TEXT NOT NULL,
        model_id TEXT NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('assistant_run', 'code_agent_gateway', 'ai_role_draft')),
        room_id TEXT,
        turn_id TEXT,
        message_id TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
      );
      CREATE INDEX idx_guest_ai_usage_events_client_created
        ON guest_ai_usage_events (client_id, created_at DESC);
    `,
  },
  {
    id: '0032_personal_agents',
    sql: `
      ALTER TABLE rooms
        ADD COLUMN personal_agent_owner_id TEXT,
        ADD COLUMN personal_agent_thread_kind TEXT CHECK (personal_agent_thread_kind IN ('main', 'task')),
        ADD COLUMN personal_agent_goal_id TEXT;
      ALTER TABLE rooms ADD CONSTRAINT rooms_personal_agent_owner_check CHECK (
        personal_agent_owner_id IS NULL OR
        (personal_agent_owner_id = creator_id AND type = 'codeAgent'
          AND code_agent_access = 'owner' AND code_agent_backend = 'codex-app-server')
      );
      CREATE INDEX idx_rooms_personal_agent_owner
        ON rooms (personal_agent_owner_id, last_activity_at DESC)
        WHERE personal_agent_owner_id IS NOT NULL;
      CREATE UNIQUE INDEX idx_rooms_personal_agent_main
        ON rooms (personal_agent_owner_id) WHERE personal_agent_thread_kind = 'main';

      CREATE TABLE personal_agent_profiles (
        client_id TEXT PRIMARY KEY REFERENCES client_account_links(client_id) ON DELETE CASCADE,
        name TEXT NOT NULL DEFAULT 'My Agent',
        avatar TEXT NOT NULL DEFAULT '✦',
        instructions TEXT NOT NULL DEFAULT '',
        memory TEXT NOT NULL DEFAULT '',
        main_room_id TEXT REFERENCES rooms(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
      );
      CREATE TABLE personal_agent_goals (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES personal_agent_profiles(client_id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        prompt TEXT NOT NULL,
        schedule TEXT NOT NULL CHECK (schedule IN ('manual', 'daily', 'weekly')),
        time TEXT NOT NULL DEFAULT '09:00',
        timezone TEXT NOT NULL DEFAULT 'UTC',
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        last_run_at TIMESTAMPTZ,
        next_run_at TIMESTAMPTZ,
        last_run_room_id TEXT REFERENCES rooms(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
      );
      CREATE INDEX idx_personal_agent_goals_due
        ON personal_agent_goals (next_run_at) WHERE enabled = TRUE AND next_run_at IS NOT NULL;
      ALTER TABLE rooms ADD CONSTRAINT rooms_personal_agent_goal_fk
        FOREIGN KEY (personal_agent_goal_id) REFERENCES personal_agent_goals(id) ON DELETE SET NULL;

      CREATE FUNCTION capture_personal_agent_room_event_metadata() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE metadata JSONB;
      BEGIN
        IF NEW.event_type = 'room.updated' THEN
          SELECT jsonb_build_object(
            'personal_agent_owner_id', personal_agent_owner_id,
            'personal_agent_thread_kind', personal_agent_thread_kind,
            'personal_agent_goal_id', personal_agent_goal_id
          ) INTO metadata FROM rooms WHERE id = NEW.room_id AND personal_agent_owner_id IS NOT NULL;
          IF metadata IS NOT NULL THEN
            NEW.payload := jsonb_set(NEW.payload, '{roomRow}', (NEW.payload->'roomRow') || metadata);
          END IF;
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER capture_personal_agent_room_event_metadata
        BEFORE INSERT ON room_events FOR EACH ROW EXECUTE FUNCTION capture_personal_agent_room_event_metadata();
    `,
  },
  {
    id: '0033_personal_agent_memory_library',
    sql: `
      CREATE TABLE personal_agent_memories (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES personal_agent_profiles(client_id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('preference', 'fact', 'topic')),
        title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
        content TEXT NOT NULL CHECK (length(content) BETWEEN 1 AND 8000),
        source TEXT NOT NULL,
        source_room_id TEXT,
        source_turn_id TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
      );
      CREATE INDEX personal_agent_memories_owner_updated ON personal_agent_memories(client_id, updated_at DESC, id);
      UPDATE rooms SET code_agent_mode = 'fullAccess' WHERE personal_agent_owner_id IS NOT NULL;
    `,
  },
  {
    id: '0034_personal_agent_conversation_archive',
    sql: `
      ALTER TABLE rooms ADD COLUMN personal_agent_archived_at TIMESTAMPTZ;
      ALTER TABLE rooms ADD CONSTRAINT rooms_personal_agent_archive_check CHECK (
        personal_agent_archived_at IS NULL OR
        (personal_agent_owner_id IS NOT NULL AND personal_agent_thread_kind = 'task')
      );

      CREATE OR REPLACE FUNCTION capture_personal_agent_room_event_metadata() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE metadata JSONB;
      BEGIN
        IF NEW.event_type = 'room.updated' THEN
          SELECT jsonb_build_object(
            'personal_agent_owner_id', personal_agent_owner_id,
            'personal_agent_thread_kind', personal_agent_thread_kind,
            'personal_agent_goal_id', personal_agent_goal_id,
            'personal_agent_archived_at', personal_agent_archived_at
          ) INTO metadata FROM rooms WHERE id = NEW.room_id AND personal_agent_owner_id IS NOT NULL;
          IF metadata IS NOT NULL THEN
            NEW.payload := jsonb_set(NEW.payload, '{roomRow}', (NEW.payload->'roomRow') || metadata);
          END IF;
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER rooms_personal_agent_archive_event
        AFTER UPDATE ON rooms FOR EACH ROW
        WHEN (NEW.personal_agent_archived_at IS DISTINCT FROM OLD.personal_agent_archived_at)
        EXECUTE FUNCTION queue_active_room_change();
    `,
  },
  {
    id: '0035_personal_agent_goal_schedules',
    sql: `
      ALTER TABLE personal_agent_goals DROP CONSTRAINT personal_agent_goals_schedule_check;
      ALTER TABLE personal_agent_goals ADD CONSTRAINT personal_agent_goals_schedule_check
        CHECK (schedule IN ('manual', 'once', 'daily', 'weekly'));
      ALTER TABLE personal_agent_goals ADD COLUMN weekday INTEGER CHECK (weekday BETWEEN 0 AND 6);
      ALTER TABLE personal_agent_goals ADD COLUMN run_at TIMESTAMPTZ;
      UPDATE personal_agent_goals SET weekday = EXTRACT(DOW FROM created_at AT TIME ZONE timezone)
        WHERE schedule = 'weekly';
      ALTER TABLE personal_agent_goals ADD CONSTRAINT personal_agent_goals_schedule_fields_check CHECK (
        (schedule <> 'weekly' OR weekday IS NOT NULL) AND (schedule <> 'once' OR run_at IS NOT NULL)
      );
    `,
  },
  {
    id: '0036_personal_agent_goal_progress',
    sql: `
      ALTER TABLE personal_agent_goals ADD COLUMN milestones JSONB NOT NULL DEFAULT '[]'::jsonb;
      ALTER TABLE personal_agent_goals ADD COLUMN completed_at TIMESTAMPTZ;
      ALTER TABLE personal_agent_goals ADD CONSTRAINT personal_agent_goals_completed_check
        CHECK (completed_at IS NULL OR (enabled = FALSE AND next_run_at IS NULL));
      CREATE TRIGGER rooms_personal_agent_goal_change_event
        AFTER UPDATE ON rooms FOR EACH ROW
        WHEN (NEW.personal_agent_goal_id IS DISTINCT FROM OLD.personal_agent_goal_id)
        EXECUTE FUNCTION queue_active_room_change();
    `,
  },
  {
    id: '0037_personal_agent_topic_handoff',
    sql: `
      ALTER TABLE personal_agent_memories ADD COLUMN provenance JSONB NOT NULL DEFAULT '[]'::jsonb;
      UPDATE personal_agent_memories SET provenance = jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
        'label', source, 'roomId', source_room_id, 'turnId', source_turn_id, 'recordedAt', updated_at
      )));
      ALTER TABLE rooms ADD COLUMN personal_agent_memory_id TEXT
        REFERENCES personal_agent_memories(id) ON DELETE SET NULL;
      ALTER TABLE rooms ADD CONSTRAINT rooms_personal_agent_memory_check CHECK (
        personal_agent_memory_id IS NULL OR (personal_agent_owner_id IS NOT NULL AND personal_agent_thread_kind = 'task')
      );
      CREATE OR REPLACE FUNCTION capture_personal_agent_room_event_metadata() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE metadata JSONB;
      BEGIN
        IF NEW.event_type = 'room.updated' THEN
          SELECT jsonb_build_object(
            'personal_agent_owner_id', personal_agent_owner_id,
            'personal_agent_thread_kind', personal_agent_thread_kind,
            'personal_agent_goal_id', personal_agent_goal_id,
            'personal_agent_archived_at', personal_agent_archived_at,
            'personal_agent_memory_id', personal_agent_memory_id
          ) INTO metadata FROM rooms WHERE id = NEW.room_id AND personal_agent_owner_id IS NOT NULL;
          IF metadata IS NOT NULL THEN
            NEW.payload := jsonb_set(NEW.payload, '{roomRow}', (NEW.payload->'roomRow') || metadata);
          END IF;
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER rooms_personal_agent_memory_change_event
        AFTER UPDATE ON rooms FOR EACH ROW
        WHEN (NEW.personal_agent_memory_id IS DISTINCT FROM OLD.personal_agent_memory_id)
        EXECUTE FUNCTION queue_active_room_change();
    `,
  },
  {
    id: '0038_personal_agent_results',
    sql: `
      CREATE TABLE personal_agent_results (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES personal_agent_profiles(client_id) ON DELETE CASCADE,
        room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
        turn_id TEXT NOT NULL REFERENCES room_agent_turns(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('plan', 'document', 'web')),
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        filename TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        byte_size INTEGER NOT NULL CHECK (byte_size > 0 AND byte_size <= 4194304),
        object_key TEXT NOT NULL UNIQUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
      );
      CREATE INDEX personal_agent_results_owner_room_turn ON personal_agent_results(client_id, room_id, turn_id, created_at DESC);
    `,
  },
  {
    id: '0039_personal_agent_browser',
    sql: `
      CREATE TABLE personal_agent_browser_sessions (
        room_id TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
        id TEXT NOT NULL UNIQUE,
        client_id TEXT NOT NULL REFERENCES personal_agent_profiles(client_id) ON DELETE CASCADE,
        url TEXT NOT NULL,
        title TEXT NOT NULL,
        encrypted_state TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
      );
      CREATE TABLE personal_agent_browser_observations (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES personal_agent_profiles(client_id) ON DELETE CASCADE,
        room_id TEXT NOT NULL REFERENCES personal_agent_browser_sessions(room_id) ON DELETE CASCADE,
        turn_id TEXT NOT NULL REFERENCES room_agent_turns(id) ON DELETE CASCADE,
        url TEXT NOT NULL,
        title TEXT NOT NULL,
        object_key TEXT NOT NULL UNIQUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
      );
      CREATE INDEX personal_agent_browser_observations_turn ON personal_agent_browser_observations(client_id,room_id,turn_id,created_at DESC);
    `,
  },
  {
    id: '0040_personal_agent_ideas',
    sql: `
      CREATE TABLE personal_agent_ideas (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES personal_agent_profiles(client_id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        reason TEXT NOT NULL,
        prompt TEXT NOT NULL,
        source_kind TEXT NOT NULL CHECK (source_kind IN ('goal','memory','result','browser')),
        source_id TEXT NOT NULL,
        source_recorded_at TIMESTAMPTZ NOT NULL,
        source JSONB NOT NULL,
        automatic BOOLEAN NOT NULL DEFAULT FALSE,
        status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','accepted','dismissed')),
        accepted_room_id TEXT REFERENCES rooms(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        UNIQUE (client_id, source_kind, source_id, source_recorded_at)
      );
      CREATE INDEX personal_agent_ideas_owner_status ON personal_agent_ideas(client_id,status,created_at DESC);
    `,
  },
  {
    id: '0041_personal_agent_tracking_notifications',
    sql: `
      ALTER TABLE rooms DROP CONSTRAINT rooms_personal_agent_thread_kind_check;
      ALTER TABLE rooms ADD CONSTRAINT rooms_personal_agent_thread_kind_check
        CHECK (personal_agent_thread_kind IN ('main','task','watch'));
      ALTER TABLE personal_agent_profiles ADD COLUMN show_updates BOOLEAN NOT NULL DEFAULT TRUE;
      ALTER TABLE personal_agent_profiles ADD COLUMN push_enabled BOOLEAN NOT NULL DEFAULT TRUE;
      CREATE TABLE personal_agent_watches (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES personal_agent_profiles(client_id) ON DELETE CASCADE,
        room_id TEXT NOT NULL UNIQUE REFERENCES rooms(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
        title TEXT NOT NULL, url TEXT NOT NULL,
        condition TEXT NOT NULL CHECK (condition IN ('change','contains','price_below')),
        value TEXT NOT NULL DEFAULT '',
        interval_minutes INTEGER NOT NULL CHECK (interval_minutes BETWEEN 1 AND 1440),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused')),
        epoch INTEGER NOT NULL DEFAULT 0, checks INTEGER NOT NULL DEFAULT 0,
        failures INTEGER NOT NULL DEFAULT 0, failure_streak INTEGER NOT NULL DEFAULT 0,
        next_check_at TIMESTAMPTZ, last_checked_at TIMESTAMPTZ,
        last_url TEXT, last_title TEXT, last_text TEXT, matched BOOLEAN NOT NULL DEFAULT FALSE,
        error TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(), updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        UNIQUE (client_id,url,condition,value)
      );
      CREATE INDEX personal_agent_watches_due ON personal_agent_watches(next_check_at) WHERE status='active';
      CREATE TABLE personal_agent_notifications (
        id TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES personal_agent_profiles(client_id) ON DELETE CASCADE,
        event_key TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('task_complete','task_error','watch_match','watch_error')),
        title TEXT NOT NULL, body TEXT NOT NULL,
        room_id TEXT REFERENCES rooms(id) ON DELETE SET NULL,
        watch_id TEXT REFERENCES personal_agent_watches(id) ON DELETE SET NULL,
        source JSONB, read_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        UNIQUE (client_id,event_key)
      );
      CREATE INDEX personal_agent_notifications_owner_created ON personal_agent_notifications(client_id,created_at DESC,id);
    `,
  },
  {
    id: '0042_personal_agent_files',
    sql: `
      CREATE TABLE personal_agent_files (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES personal_agent_profiles(client_id) ON DELETE CASCADE,
        name TEXT NOT NULL, byte_size INTEGER NOT NULL CHECK (byte_size BETWEEN 1 AND 10485760),
        page_count INTEGER NOT NULL CHECK (page_count BETWEEN 1 AND 500),
        fields JSONB NOT NULL, object_key TEXT NOT NULL UNIQUE, source TEXT NOT NULL,
        parent_id TEXT REFERENCES personal_agent_files(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
      );
      CREATE INDEX personal_agent_files_owner_created ON personal_agent_files(client_id,created_at DESC,id);
    `,
  },
  {
    id: '0043_personal_agent_structured_results',
    sql: `
      ALTER TABLE personal_agent_results DROP CONSTRAINT personal_agent_results_kind_check;
      ALTER TABLE personal_agent_results ADD CONSTRAINT personal_agent_results_kind_check
        CHECK (kind IN ('plan','document','web','comparison','finance'));
      ALTER TABLE personal_agent_results ADD COLUMN data JSONB;
    `,
  },
  {
    id: '0044_personal_agent_task_inputs',
    sql: `
      CREATE TABLE personal_agent_input_requests (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES personal_agent_profiles(client_id) ON DELETE CASCADE,
        room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
        turn_id TEXT NOT NULL REFERENCES room_agent_turns(id) ON DELETE CASCADE,
        question TEXT NOT NULL, fields JSONB NOT NULL,
        file_id TEXT REFERENCES personal_agent_files(id) ON DELETE SET NULL,
        answer JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(), answered_at TIMESTAMPTZ
      );
      CREATE INDEX personal_agent_inputs_owner_room ON personal_agent_input_requests(client_id,room_id,created_at);
    `,
  },
  {
    id: '0045_personal_agent_fox_avatar',
    sql: `ALTER TABLE personal_agent_profiles ALTER COLUMN avatar SET DEFAULT '🦊';
      UPDATE personal_agent_profiles SET avatar='🦊' WHERE avatar='✦';`,
  },
  {
    id: '0046_personal_agent_tone',
    sql: `ALTER TABLE personal_agent_profiles ADD COLUMN tone TEXT NOT NULL DEFAULT 'warm'
      CHECK(tone IN ('warm','concise','thoughtful'));`,
  },
  {
    id: '0047_personal_agent_google',
    sql: `
      CREATE TABLE personal_google_credentials (
        client_id TEXT PRIMARY KEY REFERENCES personal_agent_profiles(client_id) ON DELETE CASCADE,
        generation TEXT NOT NULL,connection_id TEXT,secret JSONB
      );
      CREATE TABLE personal_google_oauth_states (
        id TEXT PRIMARY KEY,client_id TEXT NOT NULL REFERENCES personal_agent_profiles(client_id) ON DELETE CASCADE,
        generation TEXT NOT NULL,verifier TEXT NOT NULL,scopes JSONB NOT NULL,expires_at TIMESTAMPTZ NOT NULL
      );
      CREATE TABLE personal_google_records (
        client_id TEXT NOT NULL REFERENCES personal_agent_profiles(client_id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK(kind IN ('mail','event','draft','action','attachment')),
        id TEXT NOT NULL,data JSONB NOT NULL,connection_id TEXT,updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY(client_id,kind,id)
      );
      CREATE INDEX personal_google_records_owner_kind ON personal_google_records(client_id,kind,updated_at DESC);
    `,
  },

  {
    id: '0048_personal_agent_openmuse_identity',
    sql: `
      INSERT INTO personal_agent_memories
        (id,client_id,kind,title,content,source,provenance,created_at,updated_at)
      SELECT 'legacy-instructions-' || client_id,client_id,'preference','Personal preferences',instructions,
        'User added in Apps',jsonb_build_array(jsonb_build_object('label','User added in Apps','recordedAt',updated_at)),created_at,updated_at
      FROM personal_agent_profiles WHERE length(trim(instructions)) > 0;
      INSERT INTO personal_agent_memories
        (id,client_id,kind,title,content,source,provenance,created_at,updated_at)
      SELECT 'legacy-about-' || client_id || '-' || part,client_id,'fact',
        'About me' || CASE WHEN length(memory)>8000 THEN ' (' || part || ')' ELSE '' END,
        substring(memory FROM (part-1)*8000+1 FOR 8000),'User added in Apps',
        jsonb_build_array(jsonb_build_object('label','User added in Apps','recordedAt',updated_at)),created_at,updated_at
      FROM personal_agent_profiles CROSS JOIN LATERAL generate_series(1,ceil(length(memory)/8000.0)::integer) AS part
      WHERE length(trim(memory)) > 0;
      UPDATE personal_agent_profiles SET instructions='',memory='',
        avatar=CASE WHEN avatar IN ('sky','sand','lilac') THEN avatar ELSE 'sky' END,
        updated_at=GREATEST(clock_timestamp(),updated_at+INTERVAL '1 millisecond');
      ALTER TABLE personal_agent_profiles ALTER COLUMN avatar SET DEFAULT 'sky';
      ALTER TABLE personal_agent_profiles ADD CONSTRAINT personal_agent_avatar_check CHECK(avatar IN ('sky','sand','lilac'));
    `,
  },
  {
    id:'0049_personal_agent_delegated_tasks',
    sql:`CREATE TABLE personal_agent_tasks(
      room_id TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
      client_id TEXT NOT NULL REFERENCES personal_agent_profiles(client_id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('plan','document','finance','agent')),
      prompt TEXT NOT NULL,input JSONB NOT NULL DEFAULT '{}'::jsonb,created_at TIMESTAMPTZ NOT NULL
    );CREATE INDEX personal_agent_tasks_owner ON personal_agent_tasks(client_id,created_at DESC);`,
  },
  {
    id:'0050_personal_agent_computer',
    sql:`CREATE TABLE personal_agent_computer_records(
      client_id TEXT NOT NULL REFERENCES personal_agent_profiles(client_id) ON DELETE CASCADE,
      kind TEXT NOT NULL,id TEXT NOT NULL,data JSONB NOT NULL,updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY(client_id,kind,id)
    );CREATE INDEX personal_computer_owner_kind ON personal_agent_computer_records(client_id,kind,updated_at DESC);`,
  },
  {
    id:'0051_personal_agent_openmuse_goals_tracking',
    sql:`ALTER TABLE personal_agent_goals ADD COLUMN category TEXT NOT NULL DEFAULT 'Something else';
      ALTER TABLE personal_agent_watches DROP CONSTRAINT personal_agent_watches_status_check;
      ALTER TABLE personal_agent_watches ADD CONSTRAINT personal_agent_watches_status_check CHECK(status IN ('active','paused','stopped'));
      ALTER TABLE personal_agent_watches DROP CONSTRAINT personal_agent_watches_interval_minutes_check;
      ALTER TABLE personal_agent_watches ADD CONSTRAINT personal_agent_watches_interval_minutes_check CHECK(interval_minutes BETWEEN 1 AND 10080);`,
  },
  {
    id:'0052_personal_agent_openmuse_mail_ideas',
    sql:`ALTER TABLE personal_agent_ideas ADD COLUMN task_kind TEXT NOT NULL DEFAULT 'plan' CHECK(task_kind IN ('plan','document','finance','agent'));
      ALTER TABLE personal_agent_ideas ADD COLUMN input JSONB NOT NULL DEFAULT '{}'::jsonb;
      ALTER TABLE personal_agent_ideas DROP CONSTRAINT personal_agent_ideas_source_kind_check;
      ALTER TABLE personal_agent_ideas ADD CONSTRAINT personal_agent_ideas_source_kind_check CHECK(source_kind IN ('goal','memory','result','browser','mail'));
      ALTER TABLE personal_agent_ideas DROP CONSTRAINT personal_agent_ideas_client_id_source_kind_source_id_source_key;
      ALTER TABLE personal_agent_ideas ADD CONSTRAINT personal_agent_idea_source_task_unique UNIQUE(client_id,source_kind,source_id,source_recorded_at,task_kind);
      UPDATE personal_agent_ideas SET input=jsonb_build_object('goalId',source_id) WHERE source_kind='goal';`,
  },
  {
    id:'0053_personal_agent_task_controls',
    sql:`ALTER TABLE rooms ADD COLUMN personal_agent_task_control TEXT CHECK(personal_agent_task_control IN ('paused','cancelled'));
      ALTER TABLE personal_agent_goals ALTER COLUMN category SET DEFAULT 'Personal';`,
  },
  {
    id:'0054_personal_agent_task_updates',
    sql:`ALTER TABLE personal_agent_notifications DROP CONSTRAINT personal_agent_notifications_kind_check;
      ALTER TABLE personal_agent_notifications ADD CONSTRAINT personal_agent_notifications_kind_check CHECK(kind IN ('task_complete','task_error','task_input','task_review','watch_match','watch_error'));`,
  },
  {
    id:'0055_personal_agent_review_outcomes',
    sql:`ALTER TABLE rooms DROP CONSTRAINT rooms_personal_agent_task_control_check;
      ALTER TABLE rooms ADD CONSTRAINT rooms_personal_agent_task_control_check CHECK(personal_agent_task_control IN ('paused','cancelled','error'));
      ALTER TABLE rooms ADD COLUMN personal_agent_resumed_turn_id TEXT;`,
  },
  {
    id:'0056_personal_agent_workspace_timeline',
    sql:`ALTER TABLE personal_google_records DROP CONSTRAINT personal_google_records_kind_check;
      ALTER TABLE personal_google_records ADD CONSTRAINT personal_google_records_kind_check CHECK(kind IN ('mail','event','draft','action','attachment','activity'));`,
  },
  {
    id:'0057_personal_agent_browser_sessions',
    sql:`ALTER TABLE rooms DROP CONSTRAINT rooms_personal_agent_thread_kind_check;
      ALTER TABLE rooms ADD CONSTRAINT rooms_personal_agent_thread_kind_check CHECK(personal_agent_thread_kind IN ('main','task','watch','browser'));
      ALTER TABLE personal_agent_browser_sessions ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','closed','error'));
      ALTER TABLE personal_agent_browser_sessions ADD COLUMN preview_object_key TEXT;`,
  },
  {
    id:'0058_personal_agent_task_artifacts',
    sql:`CREATE TABLE personal_agent_task_files (
        room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
        file_id TEXT NOT NULL REFERENCES personal_agent_files(id) ON DELETE CASCADE,
        turn_id TEXT NOT NULL REFERENCES room_agent_turns(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY(room_id,file_id)
      );
      ALTER TABLE personal_agent_browser_observations DROP CONSTRAINT personal_agent_browser_observations_room_id_fkey;
      ALTER TABLE personal_agent_browser_observations ADD CONSTRAINT personal_agent_browser_observations_room_id_fkey FOREIGN KEY(room_id) REFERENCES rooms(id) ON DELETE CASCADE;
      ALTER TABLE personal_agent_browser_observations ADD COLUMN browser_session_id TEXT REFERENCES personal_agent_browser_sessions(id) ON DELETE SET NULL;
      UPDATE personal_agent_browser_observations observation SET browser_session_id=session.id FROM personal_agent_browser_sessions session WHERE session.room_id=observation.room_id;`,
  },
  {
    id: '0059_personal_agent_chat_titles',
    sql: `ALTER TABLE rooms ADD COLUMN personal_agent_auto_title BOOLEAN NOT NULL DEFAULT FALSE;
      UPDATE rooms SET personal_agent_auto_title = TRUE
        WHERE personal_agent_owner_id IS NOT NULL AND personal_agent_thread_kind = 'task'
          AND personal_agent_goal_id IS NULL AND name IN ('Side chat', '侧聊天')
          AND NOT EXISTS (SELECT 1 FROM personal_agent_tasks task WHERE task.room_id = rooms.id);
      CREATE OR REPLACE FUNCTION capture_personal_agent_room_event_metadata() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE metadata JSONB;
      BEGIN
        IF NEW.event_type = 'room.updated' THEN
          SELECT jsonb_build_object(
            'personal_agent_owner_id', personal_agent_owner_id,
            'personal_agent_thread_kind', personal_agent_thread_kind,
            'personal_agent_goal_id', personal_agent_goal_id,
            'personal_agent_archived_at', personal_agent_archived_at,
            'personal_agent_memory_id', personal_agent_memory_id,
            'personal_agent_auto_title', personal_agent_auto_title
          ) INTO metadata FROM rooms WHERE id = NEW.room_id AND personal_agent_owner_id IS NOT NULL;
          IF metadata IS NOT NULL THEN
            NEW.payload := jsonb_set(NEW.payload, '{roomRow}', (NEW.payload->'roomRow') || metadata);
          END IF;
        END IF;
        RETURN NEW;
      END;
      $$;
      ALTER TABLE account_ai_usage_events DROP CONSTRAINT account_ai_usage_events_source_check;
      ALTER TABLE account_ai_usage_events ADD CONSTRAINT account_ai_usage_events_source_check
        CHECK (source IN ('assistant_run', 'code_agent_gateway', 'ai_role_draft', 'personal_chat_title'));
      ALTER TABLE guest_ai_usage_events DROP CONSTRAINT guest_ai_usage_events_source_check;
      ALTER TABLE guest_ai_usage_events ADD CONSTRAINT guest_ai_usage_events_source_check
        CHECK (source IN ('assistant_run', 'code_agent_gateway', 'ai_role_draft', 'personal_chat_title'));`,
  },
  {
    id: '0061_room_message_recovery_indexes',
    sql: `CREATE INDEX idx_room_messages_recover_queue ON room_messages (updated_at, room_id)
        WHERE code_agent_queued_input->>'state' IN ('starting', 'steering');
      CREATE INDEX idx_room_messages_stream_owner ON room_messages (ai_stream_owner_id)
        WHERE status = 'streaming';`,
  },
  {
    id: '0062_personal_agent_round_continuations',
    sql: `ALTER TABLE personal_agent_input_requests
        ADD COLUMN continuation_pending BOOLEAN NOT NULL DEFAULT FALSE,
        ADD COLUMN continuation_message_id TEXT;
      CREATE INDEX personal_agent_pending_answers ON personal_agent_input_requests (client_id, room_id, turn_id)
        WHERE continuation_pending;`,
  },
  {
    id: '0063_personal_agent_removed_inputs',
    sql: `CREATE TABLE personal_agent_removed_inputs (
        room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
        client_id TEXT NOT NULL,
        client_message_id TEXT NOT NULL,
        PRIMARY KEY (room_id, client_id, client_message_id)
      );`,
  },
  {
    id: '0064_personal_agent_watch_history',
    sql: `CREATE UNIQUE INDEX personal_agent_watches_live ON personal_agent_watches (client_id, url, condition, value)
        WHERE status <> 'stopped';
      CREATE INDEX personal_agent_watches_owner_created ON personal_agent_watches (client_id, created_at DESC, id);
      ALTER TABLE personal_agent_watches DROP CONSTRAINT personal_agent_watches_client_id_url_condition_value_key;`,
  },
];
