import { randomUUID } from 'node:crypto';
import type { Sql } from 'postgres';
import type { EventQuery, EventStore, KeroEvent, NewEvent } from '@kero/shared';

interface EventRow {
  id: string;
  ts: string | number;
  type: string;
  source: string;
  data: unknown;
  cause: string | null;
}

export async function initEventsTable(sql: Sql): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS events (
      id     TEXT   PRIMARY KEY,
      ts     BIGINT NOT NULL,
      type   TEXT   NOT NULL,
      source TEXT   NOT NULL,
      data   JSONB  NOT NULL,
      cause  TEXT
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS events_ts_idx ON events (ts)`;
  await sql`CREATE INDEX IF NOT EXISTS events_type_ts_idx ON events (type, ts)`;
}

/** 基于 PostgreSQL 的 EventStore 实现。 */
export class PostgresEventStore implements EventStore {
  private readonly sql: Sql;

  constructor(sql: Sql) {
    this.sql = sql;
  }

  async append<TType extends string, TData>(
    event: NewEvent<TType, TData>,
  ): Promise<KeroEvent<TType, TData>> {
    const id = randomUUID();
    const ts = event.ts ?? Date.now();
    const payload = this.sql.json((event.data ?? null) as Parameters<Sql['json']>[0]);
    const cause = event.cause ?? null;

    await this.sql`
      INSERT INTO events (id, ts, type, source, data, cause)
      VALUES (${id}, ${ts}, ${event.type}, ${event.source}, ${payload}, ${cause})
    `;

    return cause === null
      ? { id, ts, type: event.type, source: event.source, data: event.data }
      : { id, ts, type: event.type, source: event.source, data: event.data, cause };
  }

  async query(filter: EventQuery = {}): Promise<readonly KeroEvent[]> {
    const conditions = [];

    if (filter.type !== undefined) {
      if (filter.type.endsWith('.*')) {
        const prefix = filter.type.slice(0, -1).replace(/[\\%_]/g, '\\$&');
        conditions.push(this.sql`type LIKE ${prefix + '%'} ESCAPE '\\'`);
      } else {
        conditions.push(this.sql`type = ${filter.type}`);
      }
    }
    if (filter.source !== undefined) {
      conditions.push(this.sql`source = ${filter.source}`);
    }
    if (filter.since !== undefined) {
      conditions.push(this.sql`ts >= ${filter.since}`);
    }
    if (filter.until !== undefined) {
      conditions.push(this.sql`ts < ${filter.until}`);
    }

    let whereClause = this.sql``;
    if (conditions.length > 0) {
      let joined = conditions[0]!;
      for (let i = 1; i < conditions.length; i++) {
        joined = this.sql`${joined} AND ${conditions[i]!}`;
      }
      whereClause = this.sql`WHERE ${joined}`;
    }

    const orderClause =
      filter.order === 'desc' ? this.sql`ORDER BY ts DESC, id DESC` : this.sql`ORDER BY ts, id`;

    const limitClause =
      filter.limit !== undefined
        ? this.sql`LIMIT ${Math.max(0, Math.floor(filter.limit))}`
        : this.sql``;

    const rows = await this.sql<EventRow[]>`
      SELECT id, ts, type, source, data, cause
      FROM events
      ${whereClause}
      ${orderClause}
      ${limitClause}
    `;

    return rows.map((row) =>
      row.cause === null
        ? {
            id: row.id,
            ts: Number(row.ts),
            type: row.type,
            source: row.source,
            data: row.data,
          }
        : {
            id: row.id,
            ts: Number(row.ts),
            type: row.type,
            source: row.source,
            data: row.data,
            cause: row.cause,
          },
    );
  }
}
