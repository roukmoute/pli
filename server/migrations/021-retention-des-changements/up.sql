CREATE TABLE change_retention (
    id INTEGER PRIMARY KEY CHECK(id=1),
    revisions INTEGER NOT NULL CHECK(revisions BETWEEN 1 AND 1000000)
) STRICT;
INSERT INTO change_retention VALUES(1,2048);
DROP TRIGGER change_committed;
CREATE TRIGGER change_committed AFTER UPDATE OF revision ON account_revisions
WHEN NEW.revision>OLD.revision BEGIN
    INSERT INTO change_revisions VALUES(NEW.account_id,NEW.revision);
    DELETE FROM change_items WHERE account_id=NEW.account_id
        AND revision<=NEW.revision-(SELECT revisions FROM change_retention WHERE id=1);
    DELETE FROM change_revisions WHERE account_id=NEW.account_id
        AND revision<=NEW.revision-(SELECT revisions FROM change_retention WHERE id=1);
END;
