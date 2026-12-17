-- Le Flux se recycle après 90 jours par défaut, comme chez HEY. Le service donne ce
-- réglage à chaque boîte qu’il crée ; les boîtes déjà là le reçoivent ici, sauf celles
-- dont le Flux est déjà réglé. « Ne pas recycler » retire la règle, qui ne revient pas.
INSERT OR IGNORE INTO recycling_rules(account_id, kind, target, days)
SELECT id, 'flux', '', 90 FROM accounts;
