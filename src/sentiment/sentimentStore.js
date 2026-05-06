// SQLite-backed cache of scored headlines and symbol aliases. Read-heavy in
// hot loops (per-feature-row lookups), so we keep a small in-memory cache of
// "headlines for symbol within window" per call to scoreAt.

export class SentimentStore {
  constructor(repo) {
    this.repo = repo;
    this.db = repo?.db ?? null;
  }

  upsertHeadlines(headlines) {
    if (!this.db || !headlines || headlines.length === 0) return 0;
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO headlines (t, source, symbol, title, link, score, fetched_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    let inserted = 0;
    this.db.exec('BEGIN');
    try {
      const now = Date.now();
      for (const h of headlines) {
        const result = stmt.run(
          h.publishedAt ?? now,
          h.source,
          h.symbol ?? null,
          h.title,
          h.link ?? null,
          Number.isFinite(h.score) ? h.score : 0,
          now
        );
        if (result.changes > 0) inserted += 1;
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return inserted;
  }

  upsertAliases(symbol, aliases) {
    if (!this.db || !symbol || !aliases || aliases.length === 0) return 0;
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO symbol_aliases (symbol, alias) VALUES (?, ?)
    `);
    let inserted = 0;
    this.db.exec('BEGIN');
    try {
      for (const alias of aliases) {
        const result = stmt.run(symbol, alias.toLowerCase());
        if (result.changes > 0) inserted += 1;
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return inserted;
  }

  listAliases(symbol) {
    if (!this.db) return [];
    return this.db.prepare(`
      SELECT alias FROM symbol_aliases WHERE symbol = ?
    `).all(symbol).map((row) => row.alias);
  }

  selectHeadlines(symbol, { from, to }) {
    if (!this.db) return [];
    const rows = this.db.prepare(`
      SELECT t, source, title, score
      FROM headlines
      WHERE (symbol = ? OR symbol IS NULL)
        AND t BETWEEN ? AND ?
      ORDER BY t DESC
    `).all(symbol, from, to);
    return rows.map((row) => ({
      t: row.t,
      source: row.source,
      title: row.title,
      score: row.score
    }));
  }
}
