import { openStore } from "store";

// thought-records' private persistence (3.2), replicated (5): the IndexedDB cache of the
// thought records, an outbox of local changes not yet acknowledged by the server (the one
// thing that must not be lost), and a meta table for the pull cursor and the
// last-synced user. One database, its own name (11.2).
export function openThoughtRecords() {
  const db = openStore("thought-records", { thoughtRecords: "id, day", outbox: "id", meta: "key" });
  return {
    all: () => db.all("thoughtRecords"),
    put: (thoughtRecord) => db.put("thoughtRecords", thoughtRecord),
    outboxAll: () => db.all("outbox"),
    outboxPut: (row) => db.put("outbox", row),
    outboxDelete: (id) => db.delete("outbox", id),
    metaGet: async (key) => (await db.get("meta", key))?.value,
    metaPut: (key, value) => db.put("meta", { key, value }),
    // The browser is changing account (12): everything goes, outbox and cache together.
    empty: () => db.empty(),
  };
}
