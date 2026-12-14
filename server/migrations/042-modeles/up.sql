-- Modèles de rédaction de chaque compte : un nom, un objet, et un corps en texte et en
-- HTML assaini. Insérer un modèle copie son contenu dans le brouillon, qui ne garde aucun
-- lien avec lui.
CREATE TABLE templates (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    subject TEXT NOT NULL DEFAULT '',
    body_text TEXT NOT NULL DEFAULT '',
    body_html TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, id)
) STRICT;

-- Deux modèles d’un même compte ne portent pas le même nom.
CREATE UNIQUE INDEX templates_by_name ON templates(account_id, name);
