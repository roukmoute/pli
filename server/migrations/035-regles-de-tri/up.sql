-- Règles de tri de chaque boîte, appliquées chez Infomaniak à la réception et gérées par
-- l’API des filtres. La boîte garde son accès à cette API, le Service Mail et le jeton de
-- son utilisateur, chiffré comme le secret de messagerie. Elle garde aussi une copie de
-- lecture des règles, au format de l’API et dans l’ordre où l’hébergeur les applique. Chaque
-- relecture chez l’hébergeur remplace cette copie et date le moment où elle a réussi.
CREATE TABLE sorting_rules (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    mail_hosting_id INTEGER NOT NULL CHECK (mail_hosting_id > 0),
    encrypted_token BLOB NOT NULL,
    rules TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(rules) AND json_type(rules) = 'array'),
    read_at INTEGER
) STRICT;
