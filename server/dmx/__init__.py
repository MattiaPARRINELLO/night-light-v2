"""Transport DMX optionnel.

Le paquet ne charge aucune bibliothèque matérielle à l'import : `pyserial` et
`pyudmx` sont importés dans les fonctions qui ouvrent réellement une sortie.
Ainsi `import server.dmx.ws`, et donc `import server.main`, fonctionne sur une
machine sans interface branchée ni dépendance DMX installée.
"""
