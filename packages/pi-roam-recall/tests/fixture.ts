import { DatabaseSync } from "node:sqlite";
import path from "node:path";

// Fixture mirroring the pi.search plugin's index schema (plugins/search/
// database.ts): a `messages` table plus an FTS5 `message_search` over its
// text, kept in sync by insert/delete triggers. Seeded rows exercise both
// roles, two sessions, and a repeated term across sessions.
export const FIXTURE_SESSION_A = "01a00000-0000-7000-8000-000000000001";
export const FIXTURE_SESSION_B = "01a00000-0000-7000-8000-000000000002";

export const makeFixtureDb = (dir: string): string => {
  const file = path.join(dir, "search.sqlite");
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE messages (
      rowid INTEGER PRIMARY KEY, session TEXT NOT NULL, conversation TEXT NOT NULL, entry INTEGER NOT NULL,
      role TEXT NOT NULL, messageAt INTEGER NOT NULL, text TEXT NOT NULL,
      UNIQUE (session, entry)
    ) STRICT;
    CREATE VIRTUAL TABLE message_search USING fts5(text, content='messages', content_rowid='rowid');
    CREATE TRIGGER messages_insert AFTER INSERT ON messages BEGIN
      INSERT INTO message_search (rowid, text) VALUES (new.rowid, new.text);
    END;
    CREATE TRIGGER messages_delete AFTER DELETE ON messages BEGIN
      INSERT INTO message_search (message_search, rowid, text) VALUES ('delete', old.rowid, old.text);
    END;
  `);
  const insert = db.prepare(
    "INSERT INTO messages (session, conversation, entry, role, messageAt, text) VALUES (?, ?, ?, ?, ?, ?)",
  );
  insert.run(FIXTURE_SESSION_A, "main", 1, "user", 1_000, "pi-roam-recall design question");
  insert.run(FIXTURE_SESSION_A, "main", 2, "assistant", 2_000, "The design covers recall and expand.");
  insert.run(FIXTURE_SESSION_B, "main", 1, "user", 3_000, "pi-roam-recall again in another session");
  db.close();
  return file;
};
