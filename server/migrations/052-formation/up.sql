-- Formation au tri, comme celle de HEY : terminée une fois par boîte, elle ne se propose
-- plus en tête de la Réception.
CREATE TABLE training_completions (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    completed_at INTEGER NOT NULL
) STRICT;
