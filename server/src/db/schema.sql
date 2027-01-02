-- Everything lives in its own "poker" schema. Supabase publishes the "public" schema through an automatic
-- REST API; keeping these tables out of it, with row level security on and no policies, means cards, password
-- hashes and the ledger can only be reached through the game server.
CREATE SCHEMA IF NOT EXISTS poker;

CREATE TABLE IF NOT EXISTS poker.users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username      text NOT NULL,
  display_name  text NOT NULL,
  avatar        smallint NOT NULL DEFAULT 0,
  password_hash text NOT NULL,
  recovery_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_username_key ON poker.users (lower(username));

CREATE TABLE IF NOT EXISTS poker.auth_tokens (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES poker.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS poker.rooms (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  owner_id      uuid NOT NULL REFERENCES poker.users(id),
  join_policy   text NOT NULL DEFAULT 'approval' CHECK (join_policy IN ('link', 'password', 'approval')),
  password_hash text,
  config        jsonb NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS poker.room_members (
  room_id   uuid NOT NULL REFERENCES poker.rooms(id) ON DELETE CASCADE,
  user_id   uuid NOT NULL REFERENCES poker.users(id) ON DELETE CASCADE,
  role      text NOT NULL DEFAULT 'player' CHECK (role IN ('owner', 'admin', 'player')),
  status    text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'removed')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (room_id, user_id)
);
CREATE INDEX IF NOT EXISTS room_members_user ON poker.room_members (user_id);

CREATE TABLE IF NOT EXISTS poker.room_invites (
  token      text PRIMARY KEY,
  room_id    uuid NOT NULL REFERENCES poker.rooms(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES poker.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  uses       integer NOT NULL DEFAULT 0,
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS room_invites_room ON poker.room_invites (room_id);

CREATE TABLE IF NOT EXISTS poker.game_sessions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id    uuid NOT NULL REFERENCES poker.rooms(id) ON DELETE CASCADE,
  number     integer NOT NULL,
  status     text NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'closed')),
  started_by uuid NOT NULL REFERENCES poker.users(id),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at   timestamptz,
  hands      integer NOT NULL DEFAULT 0,
  UNIQUE (room_id, number)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_live_session_per_room ON poker.game_sessions (room_id) WHERE status = 'live';

-- "stack" is the chips a player holds at the table, as of the last finished hand.
CREATE TABLE IF NOT EXISTS poker.session_players (
  session_id uuid NOT NULL REFERENCES poker.game_sessions(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES poker.users(id),
  stack      integer NOT NULL DEFAULT 0 CHECK (stack >= 0),
  joined_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, user_id)
);

CREATE TABLE IF NOT EXISTS poker.buy_in_requests (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id  uuid NOT NULL REFERENCES poker.game_sessions(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES poker.users(id),
  amount      integer NOT NULL CHECK (amount > 0),
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined', 'cancelled')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  decided_by  uuid REFERENCES poker.users(id),
  decided_at  timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS one_pending_request ON poker.buy_in_requests (session_id, user_id) WHERE status = 'pending';

-- The ledger. Rows are only ever added; mistakes are fixed by adding correction rows.
CREATE TABLE IF NOT EXISTS poker.transactions (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idempotency_key text NOT NULL UNIQUE,
  room_id         uuid NOT NULL REFERENCES poker.rooms(id),
  session_id      uuid NOT NULL REFERENCES poker.game_sessions(id),
  user_id         uuid NOT NULL REFERENCES poker.users(id),
  kind            text NOT NULL CHECK (kind IN ('initial_buy_in', 'rebuy', 'add_on', 'cash_out', 'correction_buy_in', 'correction_cash_out')),
  amount          integer NOT NULL,
  note            text,
  correction_id   uuid,
  created_by      uuid NOT NULL REFERENCES poker.users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (amount > 0 OR kind IN ('correction_buy_in', 'correction_cash_out') OR (kind = 'cash_out' AND amount = 0)),
  CHECK (kind NOT LIKE 'correction%' OR (note IS NOT NULL AND correction_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS transactions_session ON poker.transactions (session_id, user_id);
CREATE INDEX IF NOT EXISTS transactions_room ON poker.transactions (room_id, created_at);

CREATE TABLE IF NOT EXISTS poker.hands (
  id             uuid PRIMARY KEY,
  session_id     uuid NOT NULL REFERENCES poker.game_sessions(id) ON DELETE CASCADE,
  number         integer NOT NULL,
  format         text NOT NULL,
  structure      text NOT NULL,
  deck_mode      text NOT NULL,
  small_blind    integer NOT NULL,
  big_blind      integer NOT NULL,
  button_seat    smallint NOT NULL,
  status         text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'complete', 'void')),
  result_type    text,
  pot            integer NOT NULL DEFAULT 0,
  started_at     timestamptz NOT NULL DEFAULT now(),
  ended_at       timestamptz,
  UNIQUE (session_id, number)
);

CREATE TABLE IF NOT EXISTS poker.hand_players (
  hand_id     uuid NOT NULL REFERENCES poker.hands(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES poker.users(id),
  seat        smallint NOT NULL,
  start_stack integer NOT NULL,
  end_stack   integer NOT NULL,
  invested    integer NOT NULL,
  won         integer NOT NULL,
  folded      boolean NOT NULL,
  shown       boolean NOT NULL,
  hand_names  jsonb,
  PRIMARY KEY (hand_id, user_id)
);
CREATE INDEX IF NOT EXISTS hand_players_user ON poker.hand_players (user_id);

-- Who won each board and with what. In 2-2 Texas the boards decide the pot without paying anything themselves.
ALTER TABLE poker.hands ADD COLUMN IF NOT EXISTS details jsonb;

-- Added with card locking. Hands played before it keep these empty.
-- allocation holds the locked cards by game, e.g. {"omaha1": ["As", "Kd"], "omaha2": [...], "texas": [...]}.
ALTER TABLE poker.hand_players ADD COLUMN IF NOT EXISTS allocation jsonb;
ALTER TABLE poker.hand_players ADD COLUMN IF NOT EXISTS locked_at timestamptz;
ALTER TABLE poker.hand_players ADD COLUMN IF NOT EXISTS locked_by text CHECK (locked_by IN ('player', 'timeout', 'automatic'));

-- Every change a player made to their cards and the lock that ended it, in order.
CREATE TABLE IF NOT EXISTS poker.card_allocations (
  hand_id  uuid NOT NULL REFERENCES poker.hands(id),
  seq      smallint NOT NULL,
  user_id  uuid NOT NULL REFERENCES poker.users(id),
  action   text NOT NULL CHECK (action IN ('arranged', 'locked')),
  by       text NOT NULL CHECK (by IN ('player', 'timeout', 'automatic')),
  cards    jsonb NOT NULL,
  at       timestamptz NOT NULL,
  PRIMARY KEY (hand_id, seq)
);

-- Every card that left the deck, in the order it was dealt.
CREATE TABLE IF NOT EXISTS poker.cards (
  hand_id  uuid NOT NULL REFERENCES poker.hands(id) ON DELETE CASCADE,
  position smallint NOT NULL,
  card     char(2) NOT NULL,
  role     text NOT NULL CHECK (role IN ('hole', 'burn', 'board')),
  user_id  uuid REFERENCES poker.users(id),
  board    smallint,
  slot     smallint NOT NULL,
  PRIMARY KEY (hand_id, position),
  UNIQUE (hand_id, card)
);

CREATE TABLE IF NOT EXISTS poker.bets (
  hand_id  uuid NOT NULL REFERENCES poker.hands(id) ON DELETE CASCADE,
  seq      smallint NOT NULL,
  user_id  uuid NOT NULL REFERENCES poker.users(id),
  street   text NOT NULL,
  action   text NOT NULL,
  amount   integer NOT NULL,
  to_total integer NOT NULL,
  all_in   boolean NOT NULL,
  auto     boolean NOT NULL DEFAULT false,
  PRIMARY KEY (hand_id, seq)
);

-- board is the game's number from 0, or -1 when a 2-2 Texas player took the whole pot by winning both Omaha boards.
CREATE TABLE IF NOT EXISTS poker.pots (
  hand_id  uuid NOT NULL REFERENCES poker.hands(id) ON DELETE CASCADE,
  pot      smallint NOT NULL,
  board    smallint NOT NULL,
  amount   integer NOT NULL,
  eligible jsonb NOT NULL,
  winners  jsonb NOT NULL,
  PRIMARY KEY (hand_id, pot, board)
);

-- The live table, saved after every action so a restart picks up mid-hand.
CREATE TABLE IF NOT EXISTS poker.table_states (
  session_id uuid PRIMARY KEY REFERENCES poker.game_sessions(id) ON DELETE CASCADE,
  state      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS poker.chat_messages (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  room_id    uuid NOT NULL REFERENCES poker.rooms(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES poker.users(id),
  body       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_room ON poker.chat_messages (room_id, id DESC);

CREATE TABLE IF NOT EXISTS poker.audit_log (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  room_id     uuid NOT NULL REFERENCES poker.rooms(id),
  session_id  uuid REFERENCES poker.game_sessions(id),
  actor_id    uuid NOT NULL REFERENCES poker.users(id),
  target_id   uuid REFERENCES poker.users(id),
  action      text NOT NULL,
  details     jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_room ON poker.audit_log (room_id, id DESC);

-- The ledger, the audit trail and the record of card locks cannot be edited or deleted, not even by the game server.
CREATE OR REPLACE FUNCTION poker.append_only() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END $$;
DROP TRIGGER IF EXISTS transactions_append_only ON poker.transactions;
CREATE TRIGGER transactions_append_only BEFORE UPDATE OR DELETE ON poker.transactions FOR EACH ROW EXECUTE FUNCTION poker.append_only();
DROP TRIGGER IF EXISTS audit_append_only ON poker.audit_log;
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON poker.audit_log FOR EACH ROW EXECUTE FUNCTION poker.append_only();

DROP TRIGGER IF EXISTS allocations_append_only ON poker.card_allocations;
CREATE TRIGGER allocations_append_only BEFORE UPDATE OR DELETE ON poker.card_allocations FOR EACH ROW EXECUTE FUNCTION poker.append_only();

CREATE OR REPLACE VIEW poker.buy_ins AS
  SELECT * FROM poker.transactions WHERE kind IN ('initial_buy_in', 'rebuy', 'add_on', 'correction_buy_in');
CREATE OR REPLACE VIEW poker.cash_outs AS
  SELECT * FROM poker.transactions WHERE kind IN ('cash_out', 'correction_cash_out');

-- One row per player per session. All ledger, leaderboard and profile figures are built from this.
CREATE OR REPLACE VIEW poker.statistics AS
SELECT
  s.room_id, sp.session_id, sp.user_id, s.number AS session_number, s.status, s.started_at, s.ended_at,
  COALESCE(t.initial_buy_in, 0)::int AS initial_buy_in,
  COALESCE(t.rebuys, 0)::int         AS rebuys,
  COALESCE(t.add_ons, 0)::int        AS add_ons,
  COALESCE(t.buy_in_corr, 0)::int    AS buy_in_corrections,
  COALESCE(t.buy_ins, 0)::int        AS buy_ins,
  COALESCE(t.cash_outs, 0)::int      AS cash_outs,
  sp.stack                           AS in_play,
  (COALESCE(t.cash_outs, 0) + sp.stack - COALESCE(t.buy_ins, 0))::int AS net,
  COALESCE(h.played, 0)::int         AS hands_played,
  COALESCE(h.won, 0)::int            AS hands_won
FROM poker.session_players sp
JOIN poker.game_sessions s ON s.id = sp.session_id
LEFT JOIN (
  SELECT session_id, user_id,
    SUM(amount) FILTER (WHERE kind = 'initial_buy_in')    AS initial_buy_in,
    SUM(amount) FILTER (WHERE kind = 'rebuy')             AS rebuys,
    SUM(amount) FILTER (WHERE kind = 'add_on')            AS add_ons,
    SUM(amount) FILTER (WHERE kind = 'correction_buy_in') AS buy_in_corr,
    SUM(amount) FILTER (WHERE kind IN ('initial_buy_in', 'rebuy', 'add_on', 'correction_buy_in')) AS buy_ins,
    SUM(amount) FILTER (WHERE kind IN ('cash_out', 'correction_cash_out')) AS cash_outs
  FROM poker.transactions GROUP BY session_id, user_id
) t ON t.session_id = sp.session_id AND t.user_id = sp.user_id
LEFT JOIN (
  SELECT hd.session_id, hp.user_id, COUNT(*) AS played, COUNT(*) FILTER (WHERE hp.won > 0) AS won
  FROM poker.hand_players hp JOIN poker.hands hd ON hd.id = hp.hand_id
  WHERE hd.status = 'complete' GROUP BY hd.session_id, hp.user_id
) h ON h.session_id = sp.session_id AND h.user_id = sp.user_id;

DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'poker' LOOP
    EXECUTE format('ALTER TABLE poker.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;
