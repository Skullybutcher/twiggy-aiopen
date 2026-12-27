import { sql } from 'drizzle-orm';
import {
  boolean, check, doublePrecision, index, integer, jsonb, pgTable, real, text,
  timestamp, unique, uniqueIndex, uuid,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  isEval: boolean('is_eval').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
});

export interface TasteProfile {
  topDishes: Array<{ dishId: string; dishName: string; restaurantId: string; restaurantName: string; count: number; lastOrderedAt: string }>;
  topRestaurants: Array<{ restaurantId: string; restaurantName: string; count: number }>;
  topCuisines: Array<{ cuisine: string; count: number }>;
  avgItemPrice: number | null;
}

export const userTasteProfiles = pgTable('user_taste_profile', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  sourceVersion: integer('source_version').notNull(),
  basedOnOrders: integer('based_on_orders').notNull(),
  summary: jsonb('summary').$type<TasteProfile>().notNull(),
});

export const sessions = pgTable('sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at').defaultNow(),
});

export const profiles = pgTable('profiles', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  address: text('address'),
  lat: doublePrecision('lat'),
  lng: doublePrecision('lng'),
  city: text('city'),
  diet: text('diet').notNull().default('veg'),
  allergens: text('allergens').array().notNull().default(sql`'{}'::text[]`),
  defaultBudget: integer('default_budget').notNull().default(500),
}, (table) => [
  check('profiles_diet_check', sql`${table.diet} in ('veg', 'jain', 'eggetarian', 'nonveg')`),
]);

export const apiTokens = pgTable('api_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  label: text('label').notNull(),
  spendLimit: integer('spend_limit'),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at').defaultNow(),
});

export const restaurants = pgTable('restaurants', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  city: text('city').notNull(),
  cuisine: text('cuisine').notNull(),
  rating: real('rating').notNull(),
  lat: doublePrecision('lat').notNull(),
  lng: doublePrecision('lng').notNull(),
  openHours: text('open_hours').notNull(),
  isOpen: boolean('is_open').notNull().default(false),
  priceBand: integer('price_band').notNull(),
  descriptionRaw: text('description_raw').notNull(),
}, (table) => [index('restaurants_city_cuisine_idx').on(table.city, table.cuisine)]);

export const dishes = pgTable('dishes', {
  id: text('id').primaryKey(),
  restaurantId: text('restaurant_id').notNull().references(() => restaurants.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  // All monetary columns store integer rupees.
  price: integer('price').notNull(),
  vegType: text('veg_type').notNull(),
  jainFriendly: boolean('jain_friendly').notNull(),
  spiceLevel: integer('spice_level').notNull(),
  allergens: text('allergens').array().notNull().default(sql`'{}'::text[]`),
  prepMinutes: integer('prep_minutes').notNull(),
  rating: real('rating').notNull(),
}, (table) => [
  check('dishes_price_check', sql`${table.price} > 0`),
  check('dishes_veg_type_check', sql`${table.vegType} in ('veg', 'egg', 'nonveg')`),
  index('dishes_restaurant_id_idx').on(table.restaurantId),
  index('dishes_price_idx').on(table.price),
]);

export const carts = pgTable('carts', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().unique().references(() => users.id, { onDelete: 'cascade' }),
  restaurantId: text('restaurant_id').references(() => restaurants.id),
  budgetCap: integer('budget_cap'),
  excludedAllergens: text('excluded_allergens').array().notNull().default(sql`'{}'::text[]`),
  maxEtaMinutes: integer('max_eta_minutes'),
  version: integer('version').notNull().default(1),
  updatedAt: timestamp('updated_at').defaultNow(),
});

export const cartItems = pgTable('cart_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  cartId: uuid('cart_id').notNull().references(() => carts.id, { onDelete: 'cascade' }),
  dishId: text('dish_id').notNull().references(() => dishes.id),
  quantity: integer('quantity').notNull(),
  addedBy: uuid('added_by').references(() => users.id),
  addedByName: text('added_by_name'),
}, (table) => [
  check('cart_items_quantity_check', sql`${table.quantity} between 1 and 20`),
  unique('cart_items_cart_dish_unique').on(table.cartId, table.dishId),
]);

export const orders = pgTable('orders', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id),
  restaurantId: text('restaurant_id').notNull().references(() => restaurants.id),
  status: text('status').notNull(),
  total: integer('total').notNull(),
  address: text('address').notNull(),
  promisedEta: integer('promised_eta').notNull(),
  placedAt: timestamp('placed_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  check('orders_status_check', sql`${table.status} in ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED')`),
  index('orders_user_id_placed_at_idx').on(table.userId, table.placedAt),
]);

export const confirmations = pgTable('confirmations', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id),
  cartId: uuid('cart_id').notNull().references(() => carts.id),
  cartVersion: integer('cart_version').notNull(),
  snapshotHash: text('snapshot_hash').notNull(),
  address: text('address'),
  maxEtaMinutes: integer('max_eta_minutes'),
  total: integer('total').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  orderId: uuid('order_id'),
});

export const orderItems = pgTable('order_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  orderId: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  dishId: text('dish_id').notNull(),
  name: text('name').notNull(),
  unitPrice: integer('unit_price').notNull(),
  quantity: integer('quantity').notNull(),
});

export const orderEvents = pgTable('order_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  orderId: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  status: text('status').notNull(),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
});

export const auditLog = pgTable('audit_log', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id'),
  tokenId: uuid('token_id'),
  tool: text('tool').notNull(),
  outcome: text('outcome').notNull(),
  reasonCode: text('reason_code'),
  durationMs: integer('duration_ms').notNull(),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
});

export const groupSessions = pgTable('group_sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  cartId: uuid('cart_id').notNull().references(() => carts.id, { onDelete: 'cascade' }),
  hostId: uuid('host_id').notNull().references(() => users.id),
  shareTokenHash: text('share_token_hash').notNull().unique(),
  restaurantId: text('restaurant_id').references(() => restaurants.id),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull().default(sql`now() + interval '30 minutes'`),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('group_sessions_open_cart_idx').on(table.cartId)
    .where(sql`${table.closedAt} IS NULL AND ${table.restaurantId} IS NOT NULL`),
]);

export const chatSessions = pgTable('chat_sessions', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  excludedAllergens: text('excluded_allergens').array().notNull().default(sql`'{}'::text[]`),
  maxEtaMinutes: integer('max_eta_minutes'),
  pendingConfirmationId: uuid('pending_confirmation_id'),
  pendingTotal: integer('pending_total'),
  pendingRequiresHighValueAck: boolean('pending_requires_high_value_ack').notNull().default(false),
  highValuePrompted: boolean('high_value_prompted').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index('chat_sessions_user_id_idx').on(table.userId),
]);

export const chatMessages = pgTable('chat_messages', {
  id: uuid('id').defaultRandom().primaryKey(),
  sessionId: uuid('session_id').notNull().references(() => chatSessions.id, { onDelete: 'cascade' }),
  role: text('role', { enum: ['user', 'assistant'] }).notNull(),
  content: text('content').notNull(),
  traceJson: jsonb('trace_json'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  check('chat_messages_role_check', sql`${table.role} in ('user', 'assistant')`),
  index('chat_messages_session_created_idx').on(table.sessionId, table.createdAt, table.id),
]);
