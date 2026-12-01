-- Initial schema: docs/architecture.md > Data model.
-- Every synced table (categories, series, todos) also carries user_id so that
-- every query can be scoped to the session's user.

CREATE SEQUENCE sync_seq AS bigint;

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  device_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);

CREATE TABLE categories (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  version integer NOT NULL DEFAULT 1,
  field_versions jsonb NOT NULL DEFAULT '{}',
  seq bigint NOT NULL,
  deleted_at timestamptz,
  name text NOT NULL,
  color text NOT NULL CHECK (color ~ '^#[0-9a-fA-F]{6}$')
);
CREATE INDEX categories_user_seq_idx ON categories (user_id, seq);

CREATE TABLE series (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  version integer NOT NULL DEFAULT 1,
  field_versions jsonb NOT NULL DEFAULT '{}',
  seq bigint NOT NULL,
  deleted_at timestamptz,
  title text NOT NULL CHECK (title <> ''),
  description text,
  start_time text CHECK (start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  duration_min integer CHECK (duration_min > 0),
  category_id uuid REFERENCES categories (id),
  overdue_behavior text NOT NULL DEFAULT 'stay' CHECK (overdue_behavior IN ('move_forward', 'stay')),
  rule_type text NOT NULL CHECK (rule_type IN ('daily', 'workdays', 'weekdays', 'biweekly', 'monthly')),
  weekdays smallint[] NOT NULL DEFAULT '{}',
  monthly_ordinal smallint CHECK (monthly_ordinal IN (1, 2, 3, 4, -1)),
  anchor_week date,
  start_date date NOT NULL,
  generated_until date
);
CREATE INDEX series_user_seq_idx ON series (user_id, seq);

CREATE TABLE todos (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  version integer NOT NULL DEFAULT 1,
  field_versions jsonb NOT NULL DEFAULT '{}',
  seq bigint NOT NULL,
  deleted_at timestamptz,
  title text NOT NULL CHECK (title <> ''),
  description text,
  start_time text CHECK (start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  duration_min integer CHECK (duration_min > 0),
  category_id uuid REFERENCES categories (id),
  -- One-off default; series instances are created with 'stay' (or the series' value).
  overdue_behavior text NOT NULL DEFAULT 'move_forward' CHECK (overdue_behavior IN ('move_forward', 'stay')),
  date date, -- null = backlog
  sort_key text COLLATE "C" NOT NULL,
  done boolean NOT NULL DEFAULT false,
  series_id uuid REFERENCES series (id),
  series_date date,
  overridden_fields text[] NOT NULL DEFAULT '{}',
  deleted_by text CHECK (deleted_by IN ('user', 'system')),
  CHECK ((series_id IS NULL) = (series_date IS NULL)),
  UNIQUE (series_id, series_date)
);
CREATE INDEX todos_user_seq_idx ON todos (user_id, seq);
CREATE INDEX todos_user_date_idx ON todos (user_id, date);

CREATE TABLE processed_ops (
  op_id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE job_runs (
  job_name text PRIMARY KEY,
  last_run_date date NOT NULL
);
