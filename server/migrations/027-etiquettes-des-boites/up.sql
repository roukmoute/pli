CREATE TABLE mailbox_labels (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 32),
    color INTEGER NOT NULL CHECK(color BETWEEN 0 AND 5)
) STRICT;

-- La réception des autres appareils suit déjà la révision de chaque boîte.
CREATE TRIGGER mailbox_label_created AFTER INSERT ON mailbox_labels BEGIN
    UPDATE account_revisions SET revision=revision+1 WHERE account_id=NEW.account_id;
END;
CREATE TRIGGER mailbox_label_updated AFTER UPDATE ON mailbox_labels
WHEN OLD.name<>NEW.name OR OLD.color<>NEW.color BEGIN
    UPDATE account_revisions SET revision=revision+1 WHERE account_id=NEW.account_id;
END;
