-- Comme chez HEY, une lettre envoyée peut encore être retenue dix secondes. Jusqu’ici, la
-- colonne valait zéro par défaut, et la page des réglages enregistrait « Aucun » tant que
-- personne ne choisissait autre chose : un zéro ne dit presque jamais un choix délibéré.
-- « Aucun » reste disponible dans les réglages de rédaction.
UPDATE compose_preferences SET undo_delay=10 WHERE undo_delay=0;
