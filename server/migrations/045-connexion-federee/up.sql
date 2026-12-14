-- Connexion fédérée OpenID Connect. Un seul fournisseur : son secret client est scellé sous
-- la clé du serveur, comme les secrets de messagerie. `creation` est la politique d’une
-- identité inconnue : 1 la rattache à la première boîte qu’elle prouve, 0 la refuse.
CREATE TABLE federation_provider (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    issuer TEXT NOT NULL,
    client_id TEXT NOT NULL,
    encrypted_secret BLOB NOT NULL,
    label TEXT NOT NULL,
    redirect_uri TEXT NOT NULL,
    creation INTEGER NOT NULL CHECK (creation IN (0, 1))
) STRICT;

-- Une identité (émetteur, sujet) ouvre le profil auquel elle est liée. Elle ne remplace
-- pas le secret de messagerie : chaque boîte garde le sien.
CREATE TABLE federated_identities (
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (issuer, subject)
) STRICT;
CREATE INDEX federated_identities_by_user ON federated_identities(user_id);

-- Une autorisation en cours, à usage unique : `state` n’est gardé que haché, avec le nonce
-- et le vérificateur PKCE. Un rattachement depuis une session garde le haché de son jeton.
CREATE TABLE federation_attempts (
    state_hash BLOB PRIMARY KEY CHECK (length(state_hash) = 32),
    nonce TEXT NOT NULL,
    verifier TEXT NOT NULL,
    trusted INTEGER NOT NULL CHECK (trusted IN (0, 1)),
    session_hash BLOB CHECK (session_hash IS NULL OR length(session_hash) = 32),
    expires_at INTEGER NOT NULL
) STRICT;

-- Une identité inconnue que la politique accepte attend la première boîte qu’elle prouve.
CREATE TABLE federation_pending (
    token_hash BLOB PRIMARY KEY CHECK (length(token_hash) = 32),
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    email TEXT,
    expires_at INTEGER NOT NULL
) STRICT;

-- Une boîte dont la messagerie refuse le secret enregistré est à reconnecter, depuis
-- `refused_at`. Une connexion réussie avec ce secret, ou un secret prouvé de nouveau, la
-- retire de cette table.
CREATE TABLE mailbox_secret_refusals (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    refused_at INTEGER NOT NULL
) STRICT;
