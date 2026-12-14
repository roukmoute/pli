-- Réglages de l’instance, posés par l’administration : une seule ligne. Chaque réglage dit
-- aussi si l’utilisateur peut le surcharger. Sans nombre de lignes par page, le serveur garde
-- sa taille de configuration (WEBMAIL_PAGE_SIZE).
CREATE TABLE global_preferences (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    theme TEXT NOT NULL DEFAULT 'clair' CHECK (theme IN ('clair','sombre','systeme')),
    theme_free INTEGER NOT NULL DEFAULT 1 CHECK (theme_free IN (0,1)),
    language TEXT NOT NULL DEFAULT 'fr' CHECK (language IN ('fr','en')),
    language_free INTEGER NOT NULL DEFAULT 1 CHECK (language_free IN (0,1)),
    time_format TEXT NOT NULL DEFAULT '24h' CHECK (time_format IN ('24h','12h')),
    time_format_free INTEGER NOT NULL DEFAULT 1 CHECK (time_format_free IN (0,1)),
    reading_width TEXT NOT NULL DEFAULT 'normale' CHECK (reading_width IN ('normale','large')),
    reading_width_free INTEGER NOT NULL DEFAULT 1 CHECK (reading_width_free IN (0,1)),
    density TEXT NOT NULL DEFAULT 'confortable' CHECK (density IN ('confortable','compacte')),
    density_free INTEGER NOT NULL DEFAULT 1 CHECK (density_free IN (0,1)),
    page_size INTEGER CHECK (page_size BETWEEN 1 AND 100),
    page_size_free INTEGER NOT NULL DEFAULT 1 CHECK (page_size_free IN (0,1))
) STRICT;
INSERT INTO global_preferences(singleton) VALUES (1);

-- Préférences d’un compte, communes à ses appareils. Une valeur absente suit le réglage de
-- l’instance, ou le comportement par défaut.
CREATE TABLE account_preferences (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    language TEXT CHECK (language IN ('fr','en')),
    time_zone TEXT,
    time_format TEXT CHECK (time_format IN ('24h','12h')),
    page_size INTEGER CHECK (page_size BETWEEN 1 AND 100),
    mark_read_on_open INTEGER CHECK (mark_read_on_open IN (0,1)),
    serial_reading INTEGER CHECK (serial_reading IN (0,1))
) STRICT;
