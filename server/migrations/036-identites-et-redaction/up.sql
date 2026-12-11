-- Identités d’envoi de chaque boîte : nom affiché, adresse et signature, en texte et en
-- HTML assaini. Chaque boîte en a une par défaut, créée à son rattachement avec son
-- adresse.
CREATE TABLE identities (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    address TEXT NOT NULL COLLATE NOCASE,
    display_name TEXT NOT NULL DEFAULT '',
    signature_text TEXT NOT NULL DEFAULT '',
    signature_html TEXT NOT NULL DEFAULT '',
    is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
    UNIQUE (account_id, address)
) STRICT;
CREATE UNIQUE INDEX identities_default ON identities(account_id) WHERE is_default;

INSERT INTO identities(account_id, address, is_default) SELECT id, address, 1 FROM accounts;
CREATE TRIGGER identity_new_account AFTER INSERT ON accounts BEGIN
    INSERT INTO identities(account_id, address, is_default) VALUES (NEW.id, NEW.address, 1);
END;

-- Préférences de rédaction de la boîte. Sans ligne, un nouveau message s’écrit en HTML
-- et Ctrl ou Cmd + Entrée n’envoie pas.
CREATE TABLE compose_preferences (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    format TEXT NOT NULL CHECK (format IN ('html', 'text')),
    send_shortcut INTEGER NOT NULL CHECK (send_shortcut IN (0, 1))
) STRICT;

-- Un brouillon garde le nom affiché de son identité au moment où elle a été choisie, et
-- son format : un brouillon en texte n’a pas de corps HTML.
ALTER TABLE drafts ADD COLUMN identity_name TEXT NOT NULL DEFAULT '';
ALTER TABLE drafts ADD COLUMN format TEXT NOT NULL DEFAULT 'html' CHECK (format IN ('html', 'text'));
