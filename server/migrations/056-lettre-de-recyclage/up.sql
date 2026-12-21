-- Une lettre interne par boîte. L’ancienne table ne contenait que les lectures.
ALTER TABLE recycling_presentations RENAME TO recycling_reads;
CREATE TABLE recycling_presentations (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    received_at INTEGER NOT NULL DEFAULT (unixepoch()),
    read_at INTEGER,
    dismissed INTEGER NOT NULL DEFAULT 0 CHECK (dismissed IN (0, 1))
) STRICT;

INSERT INTO recycling_presentations (account_id, received_at, read_at)
    SELECT a.id, coalesce(r.read_at, unixepoch()), r.read_at
    FROM accounts a LEFT JOIN recycling_reads r ON r.account_id = a.id;
DROP TABLE recycling_reads;

CREATE TRIGGER deliver_recycling_presentation AFTER INSERT ON accounts
BEGIN
    INSERT INTO recycling_presentations (account_id) VALUES (NEW.id);
END;
