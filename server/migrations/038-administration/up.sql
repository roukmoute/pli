-- Un profil peut refuser d’ouvrir une boîte encore inconnue du webmail : seules les boîtes
-- déjà rattachées s’y connectent. Il peut aussi servir les boîtes dont aucun profil actif
-- ne cite le domaine, les boîtes externes. Un seul profil actif à la fois les accepte.
ALTER TABLE server_profiles ADD COLUMN auto_provisioning INTEGER NOT NULL DEFAULT 1
    CHECK (auto_provisioning IN (0, 1));
ALTER TABLE server_profiles ADD COLUMN external_mailboxes INTEGER NOT NULL DEFAULT 0
    CHECK (external_mailboxes IN (0, 1));
CREATE UNIQUE INDEX server_profiles_external ON server_profiles(external_mailboxes)
    WHERE active AND external_mailboxes;
