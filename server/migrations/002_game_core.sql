-- MAFIA MAN PostgreSQL-native game tables.
-- Additive and idempotent: existing imported tables/data are not modified or dropped.

CREATE TABLE IF NOT EXISTS mafiaman.game_rooms (
  roomcode text PRIMARY KEY,
  host_id text NOT NULL REFERENCES mafiaman.users(id),
  assistant_moderator_id text REFERENCES mafiaman.users(id),
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','lobby','active','finished','closed')),
  room_type text NOT NULL DEFAULT 'friendly' CHECK (room_type IN ('private','invite','friendly','professional')),
  scenario text NOT NULL DEFAULT 'classic',
  max_players smallint NOT NULL DEFAULT 12 CHECK (max_players BETWEEN 4 AND 12),
  current_phase text NOT NULL DEFAULT 'lobby' CHECK (current_phase IN ('lobby','night','discussion','voting','defense','finalVoting','finished')),
  current_speaker_id text REFERENCES mafiaman.users(id),
  is_paused boolean NOT NULL DEFAULT false,
  phase_duration integer NOT NULL DEFAULT 60 CHECK (phase_duration BETWEEN 5 AND 3600),
  phase_started_at timestamptz,
  winner text,
  enabled_roles jsonb NOT NULL DEFAULT '[]'::jsonb,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mafiaman.game_room_players (
  roomcode text NOT NULL REFERENCES mafiaman.game_rooms(roomcode) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES mafiaman.users(id),
  player_name text NOT NULL,
  avatar_ref text,
  is_ready boolean NOT NULL DEFAULT false,
  is_alive boolean NOT NULL DEFAULT true,
  is_silenced boolean NOT NULL DEFAULT false,
  can_vote boolean NOT NULL DEFAULT true,
  is_moderator boolean NOT NULL DEFAULT false,
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (roomcode,user_id)
);

CREATE INDEX IF NOT EXISTS game_rooms_host_status_idx
  ON mafiaman.game_rooms(host_id,status);
CREATE INDEX IF NOT EXISTS game_room_players_user_room_idx
  ON mafiaman.game_room_players(user_id,roomcode);

CREATE TABLE IF NOT EXISTS mafiaman.game_player_roles (
  roomcode text NOT NULL,
  user_id text NOT NULL,
  role text NOT NULL,
  is_revealed boolean NOT NULL DEFAULT false,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (roomcode,user_id),
  FOREIGN KEY (roomcode,user_id)
    REFERENCES mafiaman.game_room_players(roomcode,user_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS mafiaman.game_votes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  roomcode text NOT NULL REFERENCES mafiaman.game_rooms(roomcode) ON DELETE CASCADE,
  voter_id text NOT NULL REFERENCES mafiaman.users(id),
  target_id text NOT NULL,
  phase text NOT NULL CHECK (phase IN ('night','discussion','voting','defense','finalVoting','abilityHistory')),
  round_key text NOT NULL,
  vote_type text NOT NULL,
  idempotency_key text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (roomcode,idempotency_key)
);

CREATE INDEX IF NOT EXISTS game_votes_room_phase_round_idx
  ON mafiaman.game_votes(roomcode,phase,round_key,created_at);
CREATE INDEX IF NOT EXISTS game_votes_room_voter_phase_idx
  ON mafiaman.game_votes(roomcode,voter_id,phase,round_key);

CREATE TABLE IF NOT EXISTS mafiaman.game_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  roomcode text NOT NULL REFERENCES mafiaman.game_rooms(roomcode) ON DELETE CASCADE,
  user_id text REFERENCES mafiaman.users(id),
  display_name text NOT NULL DEFAULT '',
  message_type text NOT NULL DEFAULT 'chat',
  content text NOT NULL DEFAULT '',
  target_user_id text REFERENCES mafiaman.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS game_messages_room_created_idx
  ON mafiaman.game_messages(roomcode,created_at DESC);

CREATE TABLE IF NOT EXISTS mafiaman.game_events (
  id bigserial PRIMARY KEY,
  roomcode text NOT NULL REFERENCES mafiaman.game_rooms(roomcode) ON DELETE CASCADE,
  actor_id text REFERENCES mafiaman.users(id),
  event_type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS game_events_room_created_idx
  ON mafiaman.game_events(roomcode,id);

CREATE TABLE IF NOT EXISTS mafiaman.game_action_locks (
  roomcode text NOT NULL REFERENCES mafiaman.game_rooms(roomcode) ON DELETE CASCADE,
  lock_key text NOT NULL,
  owner_token text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (roomcode,lock_key)
);
CREATE INDEX IF NOT EXISTS game_action_locks_expiry_idx
  ON mafiaman.game_action_locks(expires_at);

CREATE OR REPLACE FUNCTION mafiaman.touch_game_room_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS game_rooms_touch_updated_at ON mafiaman.game_rooms;
CREATE TRIGGER game_rooms_touch_updated_at
BEFORE UPDATE ON mafiaman.game_rooms
FOR EACH ROW EXECUTE FUNCTION mafiaman.touch_game_room_updated_at();

-- Least-privilege runtime grants; migrations are executed by the schema owner.
GRANT SELECT, INSERT, UPDATE, DELETE ON
  mafiaman.game_rooms,
  mafiaman.game_room_players,
  mafiaman.game_player_roles,
  mafiaman.game_votes,
  mafiaman.game_messages,
  mafiaman.game_events,
  mafiaman.game_action_locks
TO mafiaman_app;
GRANT USAGE, SELECT ON SEQUENCE mafiaman.game_events_id_seq TO mafiaman_app;
