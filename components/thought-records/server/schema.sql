-- thought-records' per-user store on the server (architecture.md 5): one file per user, the
-- router resolving it from the session, so neither schema nor browser names users.
-- emotion and suggestion are JSON objects, NULL for none, because they are only ever read
-- and written whole; before_strength and after_strength are the ratings from 0 to 100,
-- NULL until rated, and trap is the chosen option's id, NULL until chosen. version is
-- server-assigned; seq orders writes so a client can pull what changed since its cursor
-- without a clock. deleted marks a tombstone, kept and pulled like a change, never purged.
-- day is set when the row is born and never changes.
CREATE TABLE IF NOT EXISTS thought_records (
    id              TEXT PRIMARY KEY,
    day             TEXT NOT NULL,
    situation       TEXT NOT NULL,
    thought         TEXT NOT NULL,
    emotion         TEXT,
    before_strength INTEGER,
    trap            TEXT,
    suggestion      TEXT,
    balanced        TEXT NOT NULL,
    after_strength  INTEGER,
    version         INTEGER NOT NULL,
    seq             INTEGER NOT NULL,
    deleted         INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS thought_records_seq ON thought_records(seq);
