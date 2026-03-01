import { db } from "../db";

type ChunkableTable = {
  table: "raw_objkt_sales" | "raw_tzkt_transactions" | "raw_tzkt_transfers";
  tsColumn: "timestamp";
  idColumn: "id";
};

const CHUNKABLE_TABLES: ChunkableTable[] = [
  { table: "raw_objkt_sales", tsColumn: "timestamp", idColumn: "id" },
  { table: "raw_tzkt_transactions", tsColumn: "timestamp", idColumn: "id" },
  { table: "raw_tzkt_transfers", tsColumn: "timestamp", idColumn: "id" },
];

function isValidChunkKey(key: string): boolean {
  return /^\d{4}-\d{2}$/.test(key);
}

function chunkableByName(table: string): ChunkableTable | null {
  return CHUNKABLE_TABLES.find((t) => t.table === table) || null;
}

export function rebuildDataChunks(): {
  createdAt: string;
  tableChunks: Array<{ table: string; chunks: number; rows: number }>;
} {
  const createdAt = new Date().toISOString();

  const del = db.prepare(`DELETE FROM data_chunks WHERE table_name = ?`);
  const ins = db.prepare(
    `
    INSERT INTO data_chunks
      (table_name, chunk_key, from_ts, to_ts, from_id, to_id, row_count, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(table_name, chunk_key) DO UPDATE SET
      from_ts = excluded.from_ts,
      to_ts = excluded.to_ts,
      from_id = excluded.from_id,
      to_id = excluded.to_id,
      row_count = excluded.row_count,
      created_at = excluded.created_at
  `
  );

  const tableChunks: Array<{ table: string; chunks: number; rows: number }> = [];

  const tx = db.transaction(() => {
    for (const spec of CHUNKABLE_TABLES) {
      del.run(spec.table);

      const rows = db
        .prepare(
          `
          SELECT
            substr(${spec.tsColumn}, 1, 7) AS chunk_key,
            MIN(${spec.tsColumn}) AS from_ts,
            MAX(${spec.tsColumn}) AS to_ts,
            MIN(CAST(${spec.idColumn} AS TEXT)) AS from_id,
            MAX(CAST(${spec.idColumn} AS TEXT)) AS to_id,
            COUNT(*) AS row_count
          FROM ${spec.table}
          WHERE ${spec.tsColumn} IS NOT NULL
          GROUP BY 1
          ORDER BY 1 ASC
        `
        )
        .all() as Array<{
        chunk_key: string;
        from_ts: string;
        to_ts: string;
        from_id: string;
        to_id: string;
        row_count: number;
      }>;

      let totalRows = 0;
      for (const row of rows) {
        if (!row.chunk_key || !isValidChunkKey(row.chunk_key)) continue;
        totalRows += Number(row.row_count || 0);
        ins.run(spec.table, row.chunk_key, row.from_ts, row.to_ts, row.from_id, row.to_id, row.row_count, createdAt);
      }

      tableChunks.push({ table: spec.table, chunks: rows.length, rows: totalRows });
    }
  });

  tx();

  return { createdAt, tableChunks };
}

export function getDataChunks(tableName?: string): Array<Record<string, unknown>> {
  const base =
    `SELECT table_name, chunk_key, from_ts, to_ts, from_id, to_id, row_count, created_at FROM data_chunks`;

  if (tableName) {
    const spec = chunkableByName(tableName);
    if (!spec) {
      return [];
    }
    return db
      .prepare(`${base} WHERE table_name = ? ORDER BY chunk_key DESC`)
      .all(spec.table) as Array<Record<string, unknown>>;
  }

  return db.prepare(`${base} ORDER BY table_name ASC, chunk_key DESC`).all() as Array<Record<string, unknown>>;
}

export function getChunkRows(tableName: string, chunkKey: string, limit = 500, offset = 0): Array<Record<string, unknown>> {
  const spec = chunkableByName(tableName);
  if (!spec || !isValidChunkKey(chunkKey)) {
    return [];
  }

  const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(5000, Math.floor(limit))) : 500;
  const safeOffset = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0;

  return db
    .prepare(
      `
      SELECT *
      FROM ${spec.table}
      WHERE substr(${spec.tsColumn}, 1, 7) = ?
      ORDER BY ${spec.tsColumn} ASC
      LIMIT ? OFFSET ?
    `
    )
    .all(chunkKey, safeLimit, safeOffset) as Array<Record<string, unknown>>;
}
