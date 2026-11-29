-- La même transaction publie la révision et les identifiants qui ont changé.
CREATE TABLE change_revisions (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, PRIMARY KEY(account_id,revision)
) STRICT, WITHOUT ROWID;
CREATE TABLE change_items (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, scope TEXT NOT NULL, item TEXT NOT NULL,
    PRIMARY KEY(account_id,revision,scope,item)
) STRICT, WITHOUT ROWID;

CREATE TRIGGER change_added AFTER INSERT ON list_threads BEGIN
    INSERT INTO change_items SELECT NEW.account_id,revision+1,NEW.scope,NEW.item
      FROM account_revisions WHERE account_id=NEW.account_id
      ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER change_removed AFTER DELETE ON list_threads BEGIN
    INSERT INTO change_items SELECT OLD.account_id,revision+1,OLD.scope,OLD.item
      FROM account_revisions WHERE account_id=OLD.account_id
      ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER change_committed AFTER UPDATE OF revision ON account_revisions
WHEN NEW.revision>OLD.revision BEGIN
    INSERT INTO change_revisions VALUES(NEW.account_id,NEW.revision);
    DELETE FROM change_items WHERE account_id=NEW.account_id AND revision<=NEW.revision-2048;
    DELETE FROM change_revisions WHERE account_id=NEW.account_id AND revision<=NEW.revision-2048;
END;
