BEGIN;

ALTER TABLE cart_items ADD COLUMN IF NOT EXISTS added_by_name text;
ALTER TABLE group_sessions
  ADD COLUMN IF NOT EXISTS restaurant_id text REFERENCES restaurants(id),
  ADD COLUMN IF NOT EXISTS closed_at timestamptz,
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ALTER COLUMN expires_at SET DEFAULT (now() + interval '30 minutes');

CREATE UNIQUE INDEX IF NOT EXISTS group_sessions_open_cart_idx
  ON group_sessions (cart_id) WHERE closed_at IS NULL AND restaurant_id IS NOT NULL;

COMMIT;
