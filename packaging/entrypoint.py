"""Point d'entrée pour le binaire PyInstaller."""

import multiprocessing
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from server.__main__ import main  # noqa: E402

if __name__ == "__main__":
    # PyInstaller ne rejoue pas le script d'entrée : sans freeze_support, le
    # contexte « spawn » des workers d'analyse relance le binaire avec les
    # arguments internes de multiprocessing, qu'argparse refuse. Le serveur
    # démarre, puis chaque analyse échoue.
    multiprocessing.freeze_support()
    raise SystemExit(main())
