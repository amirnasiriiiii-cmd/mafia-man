-- Additive PostgreSQL-native social, progression, store and economy schema.
-- Existing users, profiles and wallets remain the source of identity and balances.

CREATE TABLE IF NOT EXISTS mafiaman.game_speech_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  roomcode text NOT NULL REFERENCES mafiaman.game_rooms(roomcode) ON DELETE CASCADE,
  requester_id text NOT NULL REFERENCES mafiaman.users(id),
  target_id text NOT NULL REFERENCES mafiaman.users(id),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','rejected','cancelled','skipped')),
  responded_by text REFERENCES mafiaman.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz
);
CREATE INDEX IF NOT EXISTS game_speech_requests_room_status_idx
  ON mafiaman.game_speech_requests(roomcode,status,created_at);

CREATE TABLE IF NOT EXISTS mafiaman.game_speech_reactions (
  id bigserial PRIMARY KEY,
  roomcode text NOT NULL REFERENCES mafiaman.game_rooms(roomcode) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES mafiaman.users(id),
  reaction text NOT NULL CHECK(reaction IN ('like','dislike','clap','laugh','heart')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(roomcode,user_id,reaction)
);

CREATE TABLE IF NOT EXISTS mafiaman.game_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  roomcode text NOT NULL REFERENCES mafiaman.game_rooms(roomcode) ON DELETE CASCADE,
  creator_id text NOT NULL REFERENCES mafiaman.users(id),
  target_id text NOT NULL REFERENCES mafiaman.users(id),
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','rejected','completed','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz
);
CREATE INDEX IF NOT EXISTS game_challenges_room_idx ON mafiaman.game_challenges(roomcode,created_at DESC);

CREATE TABLE IF NOT EXISTS mafiaman.game_families (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  tag text NOT NULL UNIQUE,
  description text NOT NULL DEFAULT '',
  owner_id text NOT NULL REFERENCES mafiaman.users(id),
  invite_code text NOT NULL UNIQUE,
  score bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mafiaman.game_family_members (
  family_id uuid NOT NULL REFERENCES mafiaman.game_families(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES mafiaman.users(id),
  player_name text NOT NULL,
  role text NOT NULL DEFAULT 'member' CHECK(role IN ('leader','member')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(family_id,user_id),
  UNIQUE(user_id)
);
CREATE TABLE IF NOT EXISTS mafiaman.game_family_alliances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id uuid NOT NULL REFERENCES mafiaman.game_families(id) ON DELETE CASCADE,
  target_family_id uuid NOT NULL REFERENCES mafiaman.game_families(id) ON DELETE CASCADE,
  created_by text NOT NULL REFERENCES mafiaman.users(id),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','rejected')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(family_id,target_family_id),
  CHECK(family_id<>target_family_id)
);

CREATE TABLE IF NOT EXISTS mafiaman.game_activity_events (
  id bigserial PRIMARY KEY,
  user_id text NOT NULL REFERENCES mafiaman.users(id),
  event_type text NOT NULL,
  title text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  reference_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id,event_type,reference_id)
);
CREATE INDEX IF NOT EXISTS game_activity_user_date_idx
  ON mafiaman.game_activity_events(user_id,created_at DESC);

CREATE TABLE IF NOT EXISTS mafiaman.game_mission_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES mafiaman.users(id),
  mission_id text NOT NULL,
  date_key date NOT NULL,
  reward integer NOT NULL CHECK(reward>0),
  claimed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id,mission_id,date_key)
);

CREATE TABLE IF NOT EXISTS mafiaman.game_tournaments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL REFERENCES mafiaman.users(id),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','in_progress','completed','cancelled')),
  starts_at timestamptz,
  max_players integer NOT NULL DEFAULT 16 CHECK(max_players BETWEEN 4 AND 64),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mafiaman.game_tournament_members (
  tournament_id uuid NOT NULL REFERENCES mafiaman.game_tournaments(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES mafiaman.users(id),
  player_name text NOT NULL,
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tournament_id,user_id)
);
CREATE TABLE IF NOT EXISTS mafiaman.game_tournament_matches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid NOT NULL REFERENCES mafiaman.game_tournaments(id) ON DELETE CASCADE,
  round_number integer NOT NULL CHECK(round_number>0),
  match_number integer NOT NULL CHECK(match_number>0),
  player_a_id text REFERENCES mafiaman.users(id),
  player_a_name text NOT NULL DEFAULT '',
  player_b_id text REFERENCES mafiaman.users(id),
  player_b_name text NOT NULL DEFAULT '',
  winner_id text REFERENCES mafiaman.users(id),
  winner_name text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','completed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tournament_id,round_number,match_number)
);

CREATE TABLE IF NOT EXISTS mafiaman.game_store_items (
  id text PRIMARY KEY,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT 'avatar',
  price integer NOT NULL CHECK(price>=0),
  image_ref text,
  is_active boolean NOT NULL DEFAULT true,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mafiaman.game_store_inventory (
  user_id text NOT NULL REFERENCES mafiaman.users(id),
  item_id text NOT NULL REFERENCES mafiaman.game_store_items(id),
  quantity integer NOT NULL DEFAULT 0 CHECK(quantity>=0),
  is_equipped boolean NOT NULL DEFAULT false,
  acquired_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id,item_id)
);

CREATE TABLE IF NOT EXISTS mafiaman.game_wallet_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES mafiaman.users(id),
  transaction_type text NOT NULL,
  amount integer NOT NULL,
  balance_before bigint NOT NULL,
  balance_after bigint NOT NULL,
  item_id text,
  item_name text NOT NULL DEFAULT '',
  quantity integer NOT NULL DEFAULT 1,
  target_user_id text REFERENCES mafiaman.users(id),
  description text NOT NULL DEFAULT '',
  reference_id text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'completed' CHECK(status IN ('pending','completed','failed','reversed')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS game_wallet_transactions_user_idx
  ON mafiaman.game_wallet_transactions(user_id,created_at DESC);
CREATE TABLE IF NOT EXISTS mafiaman.game_wallet_audit (
  id bigserial PRIMARY KEY,
  user_id text NOT NULL REFERENCES mafiaman.users(id),
  operation text NOT NULL,
  amount bigint NOT NULL,
  balance_before bigint NOT NULL,
  balance_after bigint NOT NULL,
  reference_id text NOT NULL,
  actor_id text REFERENCES mafiaman.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id,reference_id)
);

-- Create a zero-balance wallet only where a legacy account has no wallet row.
-- Existing balances are never overwritten; new-account grants remain in the auth service.
INSERT INTO mafiaman.wallets(user_id,balance)
SELECT u.id,0 FROM mafiaman.users u
ON CONFLICT(user_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS mafiaman.game_forum_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES mafiaman.users(id),
  content text NOT NULL,
  status text NOT NULL DEFAULT 'published' CHECK(status IN ('published','hidden','removed')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mafiaman.game_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES mafiaman.users(id),
  notification_type text NOT NULL,
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_read boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS game_notifications_user_idx
  ON mafiaman.game_notifications(user_id,is_read,created_at DESC);

-- Runtime reads and updates the existing account/profile/wallet tables.
GRANT SELECT ON mafiaman.users,mafiaman.official_moderators TO mafiaman_app;
GRANT SELECT,UPDATE ON mafiaman.auth_sessions TO mafiaman_app;
GRANT SELECT,INSERT,UPDATE ON mafiaman.profiles,mafiaman.wallets TO mafiaman_app;

GRANT SELECT,INSERT,UPDATE,DELETE ON
  mafiaman.game_speech_requests,mafiaman.game_speech_reactions,
  mafiaman.game_challenges,mafiaman.game_families,mafiaman.game_family_members,
  mafiaman.game_family_alliances,mafiaman.game_activity_events,
  mafiaman.game_mission_claims,mafiaman.game_tournaments,
  mafiaman.game_tournament_members,mafiaman.game_tournament_matches,
  mafiaman.game_store_items,mafiaman.game_store_inventory,
  mafiaman.game_wallet_transactions,mafiaman.game_wallet_audit,
  mafiaman.game_forum_posts,mafiaman.game_notifications
TO mafiaman_app;
GRANT USAGE,SELECT ON SEQUENCE mafiaman.game_speech_reactions_id_seq,
  mafiaman.game_activity_events_id_seq,mafiaman.game_wallet_audit_id_seq TO mafiaman_app;
