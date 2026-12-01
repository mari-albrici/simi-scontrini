CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
--> statement-breakpoint
CREATE TABLE receipts (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  email TEXT NOT NULL,
  day TEXT NOT NULL,
  cents INTEGER NOT NULL,
  payment TEXT NOT NULL,
  last_four TEXT,
  category TEXT NOT NULL,
  notes TEXT NOT NULL,
  mime TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'inviato',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
CREATE INDEX receipts_owner ON receipts(owner_id, day);
