-- Un tableau appartient à une boîte. Les deux clés composites empêchent
-- d'y déposer une carte d'une autre boîte ou d'une colonne d'un autre tableau.
CREATE TABLE workflows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    UNIQUE (account_id,id)
) STRICT;

CREATE TABLE workflow_stages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL,
    workflow_id INTEGER NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    UNIQUE (account_id,workflow_id,id),
    FOREIGN KEY (account_id,workflow_id) REFERENCES workflows(account_id,id) ON DELETE CASCADE
) STRICT;

CREATE TABLE workflow_threads (
    account_id INTEGER NOT NULL,
    workflow_id INTEGER NOT NULL,
    stage_id INTEGER NOT NULL,
    thread_id TEXT NOT NULL,
    UNIQUE (account_id,workflow_id,thread_id),
    FOREIGN KEY (account_id,workflow_id,stage_id)
        REFERENCES workflow_stages(account_id,workflow_id,id) ON DELETE CASCADE
) STRICT;
CREATE INDEX workflows_by_thread ON workflow_threads(account_id,thread_id);

-- Si un nouvel en-tête réunit deux conversations, conserver les deux suivis.
-- Dans un tableau commun, l'étape du fil d'arrivée a priorité.
CREATE TRIGGER merge_workflow_threads AFTER UPDATE OF thread_id ON messages
WHEN NEW.thread_id != OLD.thread_id BEGIN
    INSERT INTO workflow_threads
        SELECT account_id,workflow_id,stage_id,NEW.thread_id FROM workflow_threads
        WHERE (account_id,thread_id)=(OLD.account_id,OLD.thread_id)
        ON CONFLICT DO NOTHING;
    DELETE FROM workflow_threads WHERE (account_id,thread_id)=(OLD.account_id,OLD.thread_id)
        AND NOT EXISTS (SELECT 1 FROM messages
                        WHERE (account_id,thread_id)=(OLD.account_id,OLD.thread_id));
END;

CREATE TRIGGER forget_workflow_threads AFTER DELETE ON messages
WHEN EXISTS(SELECT 1 FROM workflow_threads WHERE (account_id,thread_id)=(OLD.account_id,OLD.thread_id))
 AND NOT EXISTS(SELECT 1 FROM messages WHERE (account_id,thread_id)=(OLD.account_id,OLD.thread_id))
BEGIN
    DELETE FROM workflow_threads WHERE (account_id,thread_id)=(OLD.account_id,OLD.thread_id);
END;
