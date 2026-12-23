-- Le réglage survit à la désactivation. L’activation fixe la borne des arrivées.
CREATE TABLE away_settings (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
    enabled_at INTEGER NOT NULL,
    message TEXT NOT NULL,
    include_pending INTEGER NOT NULL CHECK (include_pending IN (0,1)),
    starts_at INTEGER,
    ends_at INTEGER,
    CHECK (starts_at < ends_at)
) STRICT;

-- Une réponse emprunte la file SMTP ordinaire, sans brouillon utilisateur.
ALTER TABLE outbox ADD COLUMN automatic INTEGER NOT NULL DEFAULT 0 CHECK (automatic IN (0,1));
CREATE TABLE away_recent (
    account_id INTEGER NOT NULL,
    sender TEXT NOT NULL COLLATE NOCASE,
    send_id TEXT NOT NULL,
    reserved_at INTEGER NOT NULL,
    PRIMARY KEY (account_id,sender),
    UNIQUE (account_id,send_id),
    FOREIGN KEY (account_id,send_id) REFERENCES outbox(account_id,id) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;

-- Une remise tardive ou incertaine décale la prochaine réponse permise.
CREATE TRIGGER away_submitted AFTER UPDATE OF state ON outbox
WHEN NEW.automatic AND NEW.state IN ('accepte','incertain')
BEGIN
    UPDATE away_recent SET reserved_at=unixepoch()
    WHERE account_id=NEW.account_id AND send_id=NEW.id;
END;

-- Un refus définitif libère l’adresse. Une copie incertaine reste protégée.
CREATE TRIGGER away_released AFTER UPDATE OF state ON outbox
WHEN NEW.automatic AND NEW.state IN ('annule','refuse')
BEGIN
    DELETE FROM away_recent WHERE account_id=NEW.account_id AND send_id=NEW.id;
END;

-- Une reprise SMTP doit encore être permise au moment de la remise. Le changement
-- d’état et le contrôle s’excluent avec un arrêt, une fin de période ou un refus du tri.
CREATE TRIGGER away_check BEFORE UPDATE OF state,data_sent ON outbox
WHEN NEW.automatic AND NEW.state='tentative' AND NOT EXISTS (
    SELECT 1 FROM away_settings a
    JOIN away_recent r ON r.account_id=a.account_id
    JOIN sender_decisions d ON d.account_id=r.account_id AND d.address=r.sender COLLATE BINARY
    WHERE a.account_id=NEW.account_id AND r.send_id=NEW.id AND a.enabled
      AND (a.starts_at IS NULL OR a.starts_at<=unixepoch())
      AND (a.ends_at IS NULL OR a.ends_at>unixepoch())
      AND (d.state='accepte' OR (d.state='en_attente' AND a.include_pending))
)
BEGIN
    UPDATE outbox SET state='annule',cancelled_at=unixepoch(),mime=NULL
    WHERE account_id=NEW.account_id AND id=NEW.id;
    SELECT RAISE(IGNORE);
END;
