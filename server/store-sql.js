// @ts-check
// Group storage on SQLite, shared by Node (node:sqlite) and Cloudflare Durable Objects (ctx.storage.sql).
// `db.all(sql, ...params)` returns rows; `db.tx(fn)` runs fn in a transaction. Everything is synchronous.
export function createGroupStore(db) {
  db.all(`CREATE TABLE IF NOT EXISTS groups (
    gid TEXT PRIMARY KEY, read_hash TEXT NOT NULL, write_hash TEXT NOT NULL,
    epoch INTEGER NOT NULL DEFAULT 0, head INTEGER NOT NULL DEFAULT 0, bytes INTEGER NOT NULL DEFAULT 0,
    closed INTEGER NOT NULL DEFAULT 0, created TEXT NOT NULL)`);
  db.all(
    'CREATE TABLE IF NOT EXISTS ops (gid TEXT NOT NULL, seq INTEGER NOT NULL, b TEXT NOT NULL, PRIMARY KEY (gid, seq))',
  );

  const insert = (gid, from, blobs) =>
    blobs.forEach((b, i) => db.all('INSERT INTO ops (gid, seq, b) VALUES (?, ?, ?)', gid, from + i + 1, b));
  const size = (blobs) => blobs.reduce((n, x) => n + x.length, 0);

  return {
    get(gid) {
      const r = db.all('SELECT read_hash, write_hash, epoch, head, bytes, closed FROM groups WHERE gid = ?', gid)[0];
      return r
        ? {
            readHash: r.read_hash,
            writeHash: r.write_hash,
            epoch: Number(r.epoch),
            head: Number(r.head),
            bytes: Number(r.bytes),
            closed: !!r.closed,
          }
        : null;
    },
    create(gid, { readHash, writeHash }) {
      db.all(
        'INSERT INTO groups (gid, read_hash, write_hash, created) VALUES (?, ?, ?, ?)',
        gid,
        readHash,
        writeHash,
        new Date().toISOString(),
      );
    },
    append(gid, blobs) {
      return db.tx(() => {
        const { head } = db.all('SELECT head FROM groups WHERE gid = ?', gid)[0];
        insert(gid, Number(head), blobs);
        db.all('UPDATE groups SET head = head + ?, bytes = bytes + ? WHERE gid = ?', blobs.length, size(blobs), gid);
        return Number(head) + blobs.length;
      });
    },
    read(gid, since, limit) {
      return db
        .all('SELECT seq, b FROM ops WHERE gid = ? AND seq > ? ORDER BY seq LIMIT ?', gid, since, limit)
        .map((r) => ({ seq: Number(r.seq), b: r.b }));
    },
    compact(gid, blobs) {
      return db.tx(() => {
        db.all('DELETE FROM ops WHERE gid = ?', gid);
        insert(gid, 0, blobs);
        db.all(
          'UPDATE groups SET epoch = epoch + 1, head = ?, bytes = ? WHERE gid = ?',
          blobs.length,
          size(blobs),
          gid,
        );
        return Number(db.all('SELECT epoch FROM groups WHERE gid = ?', gid)[0].epoch);
      });
    },
    // The group stays as a small tombstone so the id can never be re-created by someone holding the old code.
    close(gid) {
      db.tx(() => {
        db.all('DELETE FROM ops WHERE gid = ?', gid);
        db.all('UPDATE groups SET closed = 1, head = 0, bytes = 0 WHERE gid = ?', gid);
      });
    },
    totals() {
      const r = db.all('SELECT COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS bytes FROM groups')[0];
      return { groups: Number(r.n), bytes: Number(r.bytes) };
    },
  };
}
