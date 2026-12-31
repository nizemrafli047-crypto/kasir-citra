import { and, asc, desc, eq, gt, sql } from 'drizzle-orm';
import { db } from './index.ts';
import { devices, posRecords, users } from './schema.ts';

const ALLOWED_ENTITIES = new Set([
  'meta',
  'products',
  'transactions',
  'receivables',
  'settlements',
  'customers',
  'suppliers',
  'stockIn',
  'users',
  'reports',
  'views',
]);

export interface IncomingSyncRow {
  id: string;
  entity: string;
  recordId: string;
  payload: Record<string, unknown>;
  updated_at: number;
  deleted?: boolean;
  device?: string;
}

export function sanitizeRoom(room: unknown): string {
  const raw = typeof room === 'string' ? room.trim() : '';
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  return cleaned || 'citra-abadi';
}

function sanitizeText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

export async function getOrCreateUser(uid: string, email: string) {
  try {
    const result = await db
      .insert(users)
      .values({ uid, email })
      .onConflictDoUpdate({
        target: users.uid,
        set: { email },
      })
      .returning();
    return result[0];
  } catch (error) {
    console.error('Database user upsert failed:', error);
    throw new Error('Database operation failed. Please try again later.', { cause: error });
  }
}

export async function pullPosRecords(params: {
  uid: string;
  email: string;
  room: string;
  sinceSeq: number;
  limit?: number;
}) {
  const room = sanitizeRoom(params.room);
  const sinceSeq = Number.isFinite(params.sinceSeq) && params.sinceSeq >= 0 ? Math.floor(params.sinceSeq) : 0;
  const limit = Math.min(Math.max(Math.floor(params.limit ?? 500), 1), 1000);

  try {
    await getOrCreateUser(params.uid, params.email);

    const rows = await db
      .select({
        id: posRecords.id,
        room: posRecords.room,
        entity: posRecords.entity,
        recordId: posRecords.recordId,
        payload: posRecords.payload,
        updated_at: posRecords.updatedAt,
        server_seq: posRecords.serverSeq,
        deleted: posRecords.deleted,
        device: posRecords.device,
        device_id: posRecords.deviceId,
      })
      .from(posRecords)
      .where(
        and(
          eq(posRecords.ownerUid, params.uid),
          eq(posRecords.room, room),
          gt(posRecords.serverSeq, sinceSeq),
        ),
      )
      .orderBy(asc(posRecords.serverSeq))
      .limit(limit + 1);

    const hasMore = rows.length > limit;
    const slice = hasMore ? rows.slice(0, limit) : rows;
    const nextSeq = slice.length > 0 ? slice[slice.length - 1].server_seq : sinceSeq;

    return {
      rows: slice,
      nextSeq,
      hasMore,
      room,
    };
  } catch (error) {
    console.error('Database pullPosRecords failed:', error);
    throw new Error('Failed to fetch sync records. Please try again later.', { cause: error });
  }
}

export async function upsertPosRecords(params: {
  uid: string;
  email: string;
  room: string;
  deviceId: string;
  deviceName: string;
  rows: IncomingSyncRow[];
}) {
  const room = sanitizeRoom(params.room);
  const deviceId = sanitizeText(params.deviceId, 80) || 'unknown-device';
  const deviceName = sanitizeText(params.deviceName, 80);

  if (!Array.isArray(params.rows) || params.rows.length > 300) {
    throw new Error('Invalid batch size.');
  }

  const normalized = params.rows
    .map((row) => {
      if (!row || typeof row !== 'object') return null;
      const entity = sanitizeText(row.entity, 40);
      const recordId = sanitizeText(row.recordId, 160);
      const id = sanitizeText(row.id, 220) || `${entity}:${recordId}`;
      if (!ALLOWED_ENTITIES.has(entity) || !recordId || !id) return null;
      if (!row.payload || typeof row.payload !== 'object' || Array.isArray(row.payload)) return null;
      const rawUpdatedAt = Number(row.updated_at);
      const updatedAt = Number.isFinite(rawUpdatedAt) && rawUpdatedAt > 0 ? Math.floor(rawUpdatedAt) : Date.now();
      const deleted = Boolean(row.deleted);
      const device = sanitizeText(row.device, 80) || deviceName;
      return {
        pk: `${params.uid}::${room}::${id}`,
        id,
        entity,
        recordId,
        payload: row.payload,
        updatedAt,
        deleted,
        device,
      };
    })
    .filter((r): r is NonNullable<typeof r> => r !== null);

  // Deduplicate within batch keeping latest updatedAt (and deterministic tie-break)
  const deduped = new Map<string, (typeof normalized)[number]>();
  for (const row of normalized) {
    const prev = deduped.get(row.pk);
    if (!prev || row.updatedAt >= prev.updatedAt) {
      deduped.set(row.pk, row);
    }
  }
  const batch = Array.from(deduped.values());

  try {
    const owner = await getOrCreateUser(params.uid, params.email);

    return await db.transaction(async (tx) => {
      await tx
        .insert(devices)
        .values({
          pk: `${params.uid}::${room}::${deviceId}`,
          userId: owner.id,
          ownerUid: params.uid,
          room,
          deviceId,
          deviceName,
          lastSeenAt: new Date(),
        })
        .onConflictDoUpdate({
          target: devices.pk,
          set: {
            deviceName,
            lastSeenAt: new Date(),
          },
        });

      let applied = 0;
      let skipped = 0;
      let maxSeq = 0;
      const conflictIds: string[] = [];

      for (const row of batch) {
        const result = await tx
          .insert(posRecords)
          .values({
            pk: row.pk,
            userId: owner.id,
            ownerUid: params.uid,
            room,
            id: row.id,
            entity: row.entity,
            recordId: row.recordId,
            payload: row.payload,
            updatedAt: row.updatedAt,
            deleted: row.deleted,
            device: row.device,
            deviceId,
          })
          .onConflictDoUpdate({
            target: posRecords.pk,
            set: {
              payload: sql`excluded.payload`,
              updatedAt: sql`excluded.updated_at`,
              deleted: sql`excluded.deleted`,
              device: sql`excluded.device`,
              deviceId: sql`excluded.device_id`,
              serverSeq: sql`nextval(pg_get_serial_sequence('pos_records', 'server_seq'))`,
            },
            setWhere: sql`(excluded.updated_at > ${posRecords.updatedAt}) OR (excluded.updated_at = ${posRecords.updatedAt} AND excluded.device_id >= ${posRecords.deviceId})`,
          })
          .returning({
            serverSeq: posRecords.serverSeq,
          });

        if (result.length > 0) {
          applied += 1;
          if (result[0].serverSeq > maxSeq) maxSeq = result[0].serverSeq;
        } else {
          skipped += 1;
          conflictIds.push(row.id);
        }
      }

      return {
        ok: true,
        applied,
        skipped,
        maxSeq,
        conflictIds,
      };
    });
  } catch (error) {
    console.error('Database upsertPosRecords failed:', error);
    throw new Error('Failed to save sync records. Please try again later.', { cause: error });
  }
}

export async function getRoomStats(params: { uid: string; email: string; room: string }) {
  const room = sanitizeRoom(params.room);
  try {
    await getOrCreateUser(params.uid, params.email);

    const [countResult] = await db
      .select({
        totalRecords: sql<number>`count(*)::int`,
        activeRecords: sql<number>`count(*) filter (where ${posRecords.deleted} = false)::int`,
        latestSeq: sql<number>`coalesce(max(${posRecords.serverSeq}), 0)::bigint`,
      })
      .from(posRecords)
      .where(and(eq(posRecords.ownerUid, params.uid), eq(posRecords.room, room)));

    const deviceRows = await db
      .select({
        deviceId: devices.deviceId,
        deviceName: devices.deviceName,
        lastSeenAt: devices.lastSeenAt,
      })
      .from(devices)
      .where(and(eq(devices.ownerUid, params.uid), eq(devices.room, room)))
      .orderBy(desc(devices.lastSeenAt))
      .limit(20);

    return {
      room,
      totalRecords: Number(countResult?.totalRecords ?? 0),
      activeRecords: Number(countResult?.activeRecords ?? 0),
      latestSeq: Number(countResult?.latestSeq ?? 0),
      devices: deviceRows,
    };
  } catch (error) {
    console.error('Database getRoomStats failed:', error);
    throw new Error('Failed to load room status. Please try again later.', { cause: error });
  }
}

export async function getRoomBackup(params: { uid: string; email: string; room: string }) {
  const room = sanitizeRoom(params.room);
  try {
    await getOrCreateUser(params.uid, params.email);

    const rows = await db
      .select({
        id: posRecords.id,
        entity: posRecords.entity,
        recordId: posRecords.recordId,
        payload: posRecords.payload,
        updated_at: posRecords.updatedAt,
        server_seq: posRecords.serverSeq,
        deleted: posRecords.deleted,
        device: posRecords.device,
      })
      .from(posRecords)
      .where(
        and(
          eq(posRecords.ownerUid, params.uid),
          eq(posRecords.room, room),
          eq(posRecords.deleted, false),
        ),
      )
      .orderBy(asc(posRecords.serverSeq));

    return {
      exportedAt: new Date().toISOString(),
      room,
      count: rows.length,
      rows,
    };
  } catch (error) {
    console.error('Database getRoomBackup failed:', error);
    throw new Error('Failed to export backup. Please try again later.', { cause: error });
  }
}
