-- Set when the user asks for a subject's earlier comments; the next fetch reads the whole
-- timeline instead of only recent items, then clears it.
ALTER TABLE subjects ADD COLUMN history_requested_at TEXT;
