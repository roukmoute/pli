"""Garnit de 110 000 lettres fictives la base qu’un serveur vient de créer, comme le banc
de la recherche, et ouvre une session pour le jeton donné. Le serveur, au repos, la sert
ensuite telle quelle. Usage : cent_mille.py <dossier de données> <jeton en hexadécimal>"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "bench"))
from recherche_performance import garnir  # noqa: E402

if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    garnir(Path(sys.argv[1]) / "webmail.db", bytes.fromhex(sys.argv[2]))
