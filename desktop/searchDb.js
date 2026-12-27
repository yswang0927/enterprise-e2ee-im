const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

let DatabaseSync = null;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch (err) {
  console.warn('node:sqlite unavailable, desktop local search disabled:', err?.message || err);
}

/**
 * Local per-user SQLite FTS5 index for decrypted E2EE messages.
 * Plaintext never leaves the device; database files are isolated per Matrix userId
 * and removed when the user logs out or revokes the local session.
 */
class LocalSearchDb {
  constructor(baseDir) {
    this.baseDir = path.join(baseDir, 'search-index');
    this.dbs = new Map();
  }

  _dbPath(userId) {
    const raw = String(userId || 'default');
    const safe = raw.replace(/[^a-zA-Z0-9._-]/g, '_');
    const hash = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 8);
    return path.join(this.baseDir, `${safe}-${hash}.db`);
  }

  _initSchema(db) {
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS messages_meta (
        event_id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        room_name TEXT NOT NULL DEFAULT '',
        sender TEXT NOT NULL,
        ts INTEGER NOT NULL,
        body TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_meta_room_ts
        ON messages_meta(room_id, ts DESC);
      CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
        event_id UNINDEXED,
        room_id UNINDEXED,
        room_name,
        sender,
        body,
        tokenize = 'unicode61'
      );
    `);
  }

  _getDb(userId) {
    if (!userId || !DatabaseSync) return null;
    if (this.dbs.has(userId)) {
      return this.dbs.get(userId);
    }
    fs.mkdirSync(this.baseDir, { recursive: true, mode: 0o700 });
    const dbFile = this._dbPath(userId);
    let db;
    try {
      db = new DatabaseSync(dbFile);
      this._initSchema(db);
    } catch (err) {
      try {
        db?.close();
      } catch (_) {}
      for (const suffix of ['', '-wal', '-shm']) {
        try {
          if (fs.existsSync(dbFile + suffix)) fs.unlinkSync(dbFile + suffix);
        } catch (_) {}
      }
      db = new DatabaseSync(dbFile);
      this._initSchema(db);
    }
    try {
      fs.chmodSync(dbFile, 0o600);
    } catch (_) {}
    this.dbs.set(userId, db);
    return db;
  }

  upsertMessages(userId, items) {
    const db = this._getDb(userId);
    if (!db || !Array.isArray(items) || items.length === 0) return 0;

    const delFts = db.prepare('DELETE FROM messages_fts WHERE event_id = ?');
    const insMeta = db.prepare(`
      INSERT INTO messages_meta (event_id, room_id, room_name, sender, ts, body)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(event_id) DO UPDATE SET
        room_id = excluded.room_id,
        room_name = excluded.room_name,
        sender = excluded.sender,
        ts = excluded.ts,
        body = excluded.body
    `);
    const insFts = db.prepare(`
      INSERT INTO messages_fts (event_id, room_id, room_name, sender, body)
      VALUES (?, ?, ?, ?, ?)
    `);

    let count = 0;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const item of items) {
        if (!item?.eventId || !item?.roomId || !item?.body) continue;
        const body = String(item.body).trim();
        if (!body) continue;
        const roomName = String(item.roomName || '');
        const sender = String(item.sender || '');
        const ts = Number(item.ts) || Date.now();

        delFts.run(item.eventId);
        insMeta.run(item.eventId, item.roomId, roomName, sender, ts, body);
        insFts.run(item.eventId, item.roomId, roomName, sender, body);
        count++;
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return count;
  }

  removeMessage(userId, eventId) {
    const db = this._getDb(userId);
    if (!db || !eventId) return;
    db.prepare('DELETE FROM messages_fts WHERE event_id = ?').run(eventId);
    db.prepare('DELETE FROM messages_meta WHERE event_id = ?').run(eventId);
  }

  searchMessages(userId, { query, roomId = null, limit = 50 } = {}) {
    const db = this._getDb(userId);
    const q = String(query || '').trim();
    if (!db || !q) return [];

    const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const tokens = q
      .split(/\s+/)
      .map((t) => t.replace(/["'*]/g, '').trim())
      .filter(Boolean);

    // Combine FTS5 MATCH (fast token search) with LIKE fallback (exact CJK substring match)
    const seen = new Set();
    const results = [];

    if (tokens.length > 0) {
      const ftsQuery = tokens.map((t) => `"${t}"*`).join(' AND ');
      try {
        const sql = roomId
          ? `SELECT m.event_id, m.room_id, m.room_name, m.sender, m.ts, m.body
             FROM messages_fts f
             JOIN messages_meta m ON m.event_id = f.event_id
             WHERE messages_fts MATCH ? AND m.room_id = ?
             ORDER BY m.ts DESC
             LIMIT ?`
          : `SELECT m.event_id, m.room_id, m.room_name, m.sender, m.ts, m.body
             FROM messages_fts f
             JOIN messages_meta m ON m.event_id = f.event_id
             WHERE messages_fts MATCH ?
             ORDER BY m.ts DESC
             LIMIT ?`;
        const rows = roomId
          ? db.prepare(sql).all(ftsQuery, roomId, safeLimit)
          : db.prepare(sql).all(ftsQuery, safeLimit);
        for (const r of rows) {
          seen.add(r.event_id);
          results.push({
            eventId: r.event_id,
            roomId: r.room_id,
            roomName: r.room_name,
            sender: r.sender,
            ts: r.ts,
            body: r.body
          });
        }
      } catch (_) {
        // Fallback to LIKE below if FTS query syntax fails
      }
    }

    if (results.length < safeLimit) {
      const escapedQ = q.replace(/[\\%_]/g, '\\$&');
      const like = `%${escapedQ}%`;
      const remaining = safeLimit - results.length;
      const likeSql = roomId
        ? `SELECT event_id, room_id, room_name, sender, ts, body
           FROM messages_meta
           WHERE room_id = ? AND (body LIKE ? ESCAPE '\\' OR sender LIKE ? ESCAPE '\\' OR room_name LIKE ? ESCAPE '\\')
           ORDER BY ts DESC
           LIMIT ?`
        : `SELECT event_id, room_id, room_name, sender, ts, body
           FROM messages_meta
           WHERE body LIKE ? ESCAPE '\\' OR sender LIKE ? ESCAPE '\\' OR room_name LIKE ? ESCAPE '\\'
           ORDER BY ts DESC
           LIMIT ?`;
      const rows = roomId
        ? db.prepare(likeSql).all(roomId, like, like, like, remaining)
        : db.prepare(likeSql).all(like, like, like, remaining);
      for (const r of rows) {
        if (!seen.has(r.event_id)) {
          seen.add(r.event_id);
          results.push({
            eventId: r.event_id,
            roomId: r.room_id,
            roomName: r.room_name,
            sender: r.sender,
            ts: r.ts,
            body: r.body
          });
        }
      }
    }

    return results;
  }

  clearUser(userId) {
    if (!userId) return;
    const existing = this.dbs.get(userId);
    if (existing) {
      try {
        existing.close();
      } catch (_) {}
      this.dbs.delete(userId);
    }
    const dbFile = this._dbPath(userId);
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        if (fs.existsSync(dbFile + suffix)) {
          fs.unlinkSync(dbFile + suffix);
        }
      } catch (_) {}
    }
  }

  closeAll() {
    for (const db of this.dbs.values()) {
      try {
        db.close();
      } catch (_) {}
    }
    this.dbs.clear();
  }
}

module.exports = { LocalSearchDb };
