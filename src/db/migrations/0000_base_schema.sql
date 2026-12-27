-- Base schema. Apply 0001 and 0002 afterward for taste memory and group additions.
-- Existing tables are preserved; this migration does not reconcile schema drift.
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  is_eval boolean NOT NULL DEFAULT false,
  created_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  created_at timestamp DEFAULT now()
);
CREATE TABLE IF NOT EXISTS profiles (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  address text,
  lat double precision,
  lng double precision,
  city text,
  diet text NOT NULL DEFAULT 'veg',
  allergens text[] NOT NULL DEFAULT '{}'::text[],
  default_budget integer NOT NULL DEFAULT 500,
  CONSTRAINT profiles_diet_check CHECK (diet IN ('veg','jain','eggetarian','nonveg'))
);
CREATE TABLE IF NOT EXISTS api_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  label text NOT NULL,
  spend_limit integer,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamp DEFAULT now()
);
CREATE TABLE IF NOT EXISTS restaurants (
  id text PRIMARY KEY,
  name text NOT NULL,
  city text NOT NULL,
  cuisine text NOT NULL,
  rating real NOT NULL,
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  open_hours text NOT NULL,
  is_open boolean NOT NULL DEFAULT false,
  price_band integer NOT NULL,
  description_raw text NOT NULL
);
CREATE INDEX IF NOT EXISTS restaurants_city_cuisine_idx ON restaurants (city,cuisine);
CREATE TABLE IF NOT EXISTS dishes (
  id text PRIMARY KEY,
  restaurant_id text NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name text NOT NULL,
  price integer NOT NULL,
  veg_type text NOT NULL,
  jain_friendly boolean NOT NULL,
  spice_level integer NOT NULL,
  allergens text[] NOT NULL DEFAULT '{}'::text[],
  prep_minutes integer NOT NULL,
  rating real NOT NULL,
  CONSTRAINT dishes_price_check CHECK (price > 0),
  CONSTRAINT dishes_veg_type_check CHECK (veg_type IN ('veg','egg','nonveg'))
);
CREATE INDEX IF NOT EXISTS dishes_restaurant_id_idx ON dishes (restaurant_id);
CREATE INDEX IF NOT EXISTS dishes_price_idx ON dishes (price);
CREATE TABLE IF NOT EXISTS carts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id text REFERENCES restaurants(id),
  budget_cap integer,
  excluded_allergens text[] NOT NULL DEFAULT '{}'::text[],
  max_eta_minutes integer,
  version integer NOT NULL DEFAULT 1,
  updated_at timestamp DEFAULT now()
);
CREATE TABLE IF NOT EXISTS cart_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cart_id uuid NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  dish_id text NOT NULL REFERENCES dishes(id),
  quantity integer NOT NULL,
  added_by uuid REFERENCES users(id),
  CONSTRAINT cart_items_quantity_check CHECK (quantity BETWEEN 1 AND 20),
  CONSTRAINT cart_items_cart_dish_unique UNIQUE (cart_id,dish_id)
);
CREATE TABLE IF NOT EXISTS orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  restaurant_id text NOT NULL REFERENCES restaurants(id),
  status text NOT NULL,
  total integer NOT NULL,
  address text NOT NULL,
  promised_eta integer NOT NULL,
  placed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT orders_status_check CHECK (status IN ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED'))
);
CREATE INDEX IF NOT EXISTS orders_user_id_placed_at_idx ON orders (user_id,placed_at);
CREATE TABLE IF NOT EXISTS confirmations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  cart_id uuid NOT NULL REFERENCES carts(id),
  cart_version integer NOT NULL,
  snapshot_hash text NOT NULL,
  address text,
  max_eta_minutes integer,
  total integer NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  order_id uuid
);
CREATE TABLE IF NOT EXISTS order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  dish_id text NOT NULL,
  name text NOT NULL,
  unit_price integer NOT NULL,
  quantity integer NOT NULL
);
CREATE TABLE IF NOT EXISTS order_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid,
  token_id uuid,
  tool text NOT NULL,
  outcome text NOT NULL,
  reason_code text,
  duration_ms integer NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
-- 0002 adds restaurant_id, closed_at, created_at and the open-cart index.
CREATE TABLE IF NOT EXISTS group_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cart_id uuid NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  host_id uuid NOT NULL REFERENCES users(id),
  share_token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  excluded_allergens text[] NOT NULL DEFAULT '{}'::text[],
  max_eta_minutes integer,
  pending_confirmation_id uuid,
  pending_total integer,
  pending_requires_high_value_ack boolean NOT NULL DEFAULT false,
  high_value_prompted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_sessions_user_id_idx ON chat_sessions (user_id);
CREATE TABLE IF NOT EXISTS chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  role text NOT NULL,
  content text NOT NULL,
  trace_json jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chat_messages_role_check CHECK (role IN ('user','assistant'))
);
CREATE INDEX IF NOT EXISTS chat_messages_session_created_idx ON chat_messages (session_id,created_at,id);
