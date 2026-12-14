import type { PublicSet } from "publish-rules";

/** The public notes as of one moment. */
export type PublicIndex = {
  set: PublicSet;
  /** When each public note last changed (ms since the epoch), by slug key; null when unknown. */
  updated: ReadonlyMap<string, number | null>;
};

/**
 * The only way this package reaches the vault (ADR 0003, ADR 0008). An
 * implementation hands out public notes and nothing else, so no page built
 * here can show a private note however it is written.
 */
export interface PublicVault {
  index(): Promise<PublicIndex>;
  /** Markdown source of the public note with this slug key, or null when there is none. */
  readPublicNote(key: string): Promise<string | null>;
}
