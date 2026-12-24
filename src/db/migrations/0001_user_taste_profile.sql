CREATE TABLE IF NOT EXISTS user_taste_profile (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  source_version integer NOT NULL,
  based_on_orders integer NOT NULL,
  summary jsonb NOT NULL
);
