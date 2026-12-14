import { extractLinks, readFrontmatter, type NoteLink } from "obsidian-markdown";
import { declaresPublic, isPublishablePath, type Frontmatter } from "publish-rules";

/** Bump when what the index stores changes; the index is then rebuilt from the vault. */
export const PUBLISH_INDEX_VERSION = "2";

/** A note that declares itself public, as the index keeps it. */
export type IndexedNote = {
  path: string;
  /** The keys the publish rules read, and no others. */
  frontmatter: Frontmatter;
  mtime: number | null;
  /** Targets of the note's embeds, as written. */
  embeds: string[];
  /** Targets of the note's links, as written; `hidden` when the page shows another label instead. */
  links: Array<{ target: string; hidden: boolean }>;
};

/** The answer to "publish.index". `notes` is left out when the caller already has this `stamp`. */
export type PublishSnapshot = { stamp: string; ready: boolean; notes?: IndexedNote[] };

/** The answer to "publish.read". */
export type PublishRead = { stale: true } | { stale: false; contents: Record<string, string | null> };

/** What the index reads from the vault; the vault object provides it. */
export interface VaultSource {
  latestSeq(): number;
  changedDocsAfter(since: number, limit: number): { seq: number; more: boolean; docs: Array<{ docId: string; path: string | null }> };
  listFilePaths(): string[];
  readTextFile(path: string): Promise<{ docId: string; content: string | null; mtime: number | null } | null>;
}

/** The kind stored for a link whose target the page does not show (`[[target|label]]`). */
const ALIASED_LINK = "link-aliased";

const FRONTMATTER_KEYS = ["visibility", "slug", "aliases"];

/** What the index keeps of a note, or null when the note does not declare itself public (ADR 0001). */
export function describeNote(path: string, content: string): { frontmatter: Frontmatter; links: NoteLink[] } | null {
  const all = readFrontmatter(content);
  if (!declaresPublic({ path, frontmatter: all })) return null;
  const kept: Record<string, unknown> = {};
  for (const key of FRONTMATTER_KEYS) if (key in all) kept[key] = all[key];
  return { frontmatter: kept, links: extractLinks(content) };
}

/**
 * The notes that declare themselves public, kept in the vault object's own
 * SQLite database so that a reader's request does not read the whole vault.
 *
 * The index is brought up to date when it is read, not when the vault is
 * written: {@link catchUp} takes in every change since the last read before
 * anything is answered. A note that stopped being public is therefore gone
 * from the first answer after the change (ADR 0009).
 *
 * Nothing is stored about a private note beyond the fact that its path
 * awaits a look, in `publish_pending`.
 */
export class PublishIndex {
  constructor(
    private readonly sql: SqlStorage,
    private readonly vault: VaultSource,
  ) {
    sql.exec(`CREATE TABLE IF NOT EXISTS publish_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID`);
    sql.exec(`CREATE TABLE IF NOT EXISTS publish_notes (
      path TEXT PRIMARY KEY, doc_id TEXT NOT NULL, frontmatter TEXT NOT NULL, mtime REAL
    ) WITHOUT ROWID`);
    sql.exec(`CREATE INDEX IF NOT EXISTS publish_notes_doc ON publish_notes (doc_id)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS publish_links (
      from_path TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL, PRIMARY KEY (from_path, kind, target)
    ) WITHOUT ROWID`);
    // waiting = 1: the note's content was incomplete; look again after the next change.
    sql.exec(`CREATE TABLE IF NOT EXISTS publish_pending (path TEXT PRIMARY KEY, waiting INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID`);
  }

  /**
   * Take in the vault's changes, for at most `budgetMs`. `ready` is false
   * when there was more to do than time allowed: the index must not be read
   * then, and the next call continues.
   */
  async catchUp(budgetMs = 1_500): Promise<{ stamp: string; ready: boolean }> {
    const deadline = Date.now() + budgetMs;
    const latest = this.vault.latestSeq();

    // A version change, or a vault whose history restarted, invalidates everything.
    if (this.meta("version") !== PUBLISH_INDEX_VERSION || latest < this.seq()) {
      this.sql.exec(`DELETE FROM publish_notes`);
      this.sql.exec(`DELETE FROM publish_links`);
      this.sql.exec(`DELETE FROM publish_pending`);
      for (const path of this.vault.listFilePaths()) if (isPublishablePath(path)) this.queue(path);
      this.setMeta("version", PUBLISH_INDEX_VERSION);
      this.setMeta("seq", String(latest));
      this.touch();
    }

    // Queue the paths behind every change first. This part does not wait on
    // anything, so the sequence number and the queue move together.
    while (this.seq() < latest && Date.now() < deadline) {
      const batch = this.vault.changedDocsAfter(this.seq(), 500);
      for (const doc of batch.docs) {
        if (doc.path !== null) this.queue(doc.path);
        // The document may have held another path, or no file any more.
        for (const row of this.sql.exec<{ path: string }>(`SELECT path FROM publish_notes WHERE doc_id = ?`, doc.docId)) this.queue(row.path);
      }
      this.sql.exec(`UPDATE publish_pending SET waiting = 0 WHERE waiting = 1`);
      this.setMeta("seq", String(batch.seq));
      if (!batch.more && batch.seq < latest) this.setMeta("seq", String(latest));
    }

    while (Date.now() < deadline) {
      const paths = this.sql.exec<{ path: string }>(`SELECT path FROM publish_pending WHERE waiting = 0 ORDER BY path LIMIT 20`).toArray();
      if (paths.length === 0) break;
      for (const { path } of paths) await this.refresh(path);
    }

    const pending = this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM publish_pending WHERE waiting = 0`).one().n;
    return { stamp: this.stamp(), ready: this.seq() >= this.vault.latestSeq() && pending === 0 };
  }

  /** Every note that declares itself public. Call after a {@link catchUp} that was ready. */
  notes(): IndexedNote[] {
    const embeds = new Map<string, string[]>();
    const links = new Map<string, IndexedNote["links"]>();
    for (const row of this.sql.exec<{ from_path: string; kind: string; target: string }>(
      `SELECT from_path, kind, target FROM publish_links WHERE kind != 'tag' ORDER BY from_path, kind, target`,
    )) {
      if (row.kind === "embed") embeds.set(row.from_path, [...(embeds.get(row.from_path) ?? []), row.target]);
      else links.set(row.from_path, [...(links.get(row.from_path) ?? []), { target: row.target, hidden: row.kind === ALIASED_LINK }]);
    }
    return this.sql
      .exec<{ path: string; frontmatter: string; mtime: number | null }>(`SELECT path, frontmatter, mtime FROM publish_notes ORDER BY path`)
      .toArray()
      .map((row) => ({
        path: row.path,
        frontmatter: JSON.parse(row.frontmatter) as Frontmatter,
        mtime: row.mtime,
        embeds: embeds.get(row.path) ?? [],
        links: links.get(row.path) ?? [],
      }));
  }

  /**
   * Contents of indexed notes, for a caller holding the index as of `stamp`.
   * The caller decided from that index what to show; if the vault has moved
   * on since, it must decide again rather than be handed what a note says now.
   * A path that is not in the index reads as null, whatever the vault holds.
   */
  async read(stamp: string, paths: string[]): Promise<PublishRead> {
    const state = await this.catchUp();
    if (!state.ready || state.stamp !== stamp) return { stale: true };
    const contents: Record<string, string | null> = {};
    for (const path of paths) {
      const indexed = this.sql.exec(`SELECT 1 FROM publish_notes WHERE path = ?`, path).toArray().length > 0;
      contents[path] = indexed ? ((await this.vault.readTextFile(path))?.content ?? null) : null;
    }
    return { stale: false, contents };
  }

  /** Look at one path again and make the index say what the vault says now. */
  private async refresh(path: string): Promise<void> {
    const file = isPublishablePath(path) ? await this.vault.readTextFile(path) : null;
    const described = file?.content != null ? describeNote(path, file.content) : null;

    this.sql.exec(`DELETE FROM publish_links WHERE from_path = ?`, path);
    if (file && described) {
      this.sql.exec(
        `INSERT INTO publish_notes (path, doc_id, frontmatter, mtime) VALUES (?, ?, ?, ?)
         ON CONFLICT (path) DO UPDATE SET doc_id = excluded.doc_id, frontmatter = excluded.frontmatter, mtime = excluded.mtime`,
        path, file.docId, JSON.stringify(described.frontmatter), file.mtime,
      );
      for (const link of described.links) {
        const kind = link.kind === "link" && link.aliased ? ALIASED_LINK : link.kind;
        this.sql.exec(`INSERT OR IGNORE INTO publish_links (from_path, kind, target) VALUES (?, ?, ?)`, path, kind, link.target);
      }
    } else {
      // Not public, gone, or not readable yet: in every case it is not served.
      this.sql.exec(`DELETE FROM publish_notes WHERE path = ?`, path);
    }

    if (file && file.content === null) this.sql.exec(`UPDATE publish_pending SET waiting = 1 WHERE path = ?`, path);
    else this.sql.exec(`DELETE FROM publish_pending WHERE path = ?`, path);
    this.touch();
  }

  private queue(path: string): void {
    this.sql.exec(`INSERT INTO publish_pending (path, waiting) VALUES (?, 0) ON CONFLICT (path) DO UPDATE SET waiting = 0`, path);
  }

  private seq(): number {
    return Number(this.meta("seq") ?? 0);
  }

  /** Names one state of the index: it changes whenever the index does. */
  private stamp(): string {
    return `${PUBLISH_INDEX_VERSION}.${this.seq()}.${this.meta("rev") ?? "0"}`;
  }

  private touch(): void {
    this.setMeta("rev", String(Number(this.meta("rev") ?? 0) + 1));
  }

  private meta(key: string): string | null {
    return this.sql.exec<{ value: string }>(`SELECT value FROM publish_meta WHERE key = ?`, key).toArray()[0]?.value ?? null;
  }

  private setMeta(key: string, value: string): void {
    this.sql.exec(`INSERT INTO publish_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, key, value);
  }
}
