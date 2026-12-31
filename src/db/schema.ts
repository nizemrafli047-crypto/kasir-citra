import { relations } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const posRecords = pgTable(
  'pos_records',
  {
    pk: text('pk').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    ownerUid: text('owner_uid').notNull(),
    room: text('room').notNull(),
    id: text('id').notNull(),
    entity: text('entity').notNull(),
    recordId: text('record_id').notNull(),
    payload: jsonb('payload').notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    serverSeq: bigserial('server_seq', { mode: 'number' }).notNull(),
    deleted: boolean('deleted').notNull().default(false),
    device: text('device').notNull().default(''),
    deviceId: text('device_id').notNull().default(''),
  },
  (table) => [
    index('idx_pos_records_room_seq').on(table.ownerUid, table.room, table.serverSeq),
    index('idx_pos_records_room_entity').on(table.ownerUid, table.room, table.entity),
  ],
);

export const devices = pgTable(
  'devices',
  {
    pk: text('pk').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    ownerUid: text('owner_uid').notNull(),
    room: text('room').notNull(),
    deviceId: text('device_id').notNull(),
    deviceName: text('device_name').notNull().default(''),
    lastSeenAt: timestamp('last_seen_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_devices_owner_room').on(table.ownerUid, table.room),
  ],
);

export const usersRelations = relations(users, ({ many }) => ({
  records: many(posRecords),
  devices: many(devices),
}));

export const posRecordsRelations = relations(posRecords, ({ one }) => ({
  owner: one(users, {
    fields: [posRecords.userId],
    references: [users.id],
  }),
}));

export const devicesRelations = relations(devices, ({ one }) => ({
  owner: one(users, {
    fields: [devices.userId],
    references: [users.id],
  }),
}));
