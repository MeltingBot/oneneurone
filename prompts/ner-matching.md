## Correspondance avec les elements existants

{{EXISTING_ELEMENTS}}

Si une entite extraite du document pourrait correspondre a un element existant du graphe, ajoute le champ `"suggested_match"` avec le label exact de l'element existant.

Criteres de correspondance :
- **Meme personne** sous un nom different : diminutif ("Ced'" → "Cedric Dupont"), ordre inverse ("Duss Jean-Pierre" → "Jean-Pierre Duss"), translitteration ("Vladimir" → "Volodymyr"), alias, nom de famille seul
- **Meme organisation** sous une forme differente : abreviation ("BNP" → "BNP Paribas"), nom commercial vs raison sociale, avec/sans forme juridique ("Nexalta" → "Nexalta Group SAS")
- **Meme entite** avec orthographe differente : diacritiques ("Müller" → "Mueller"), espaces/tirets ("Al-Rashid" → "Al Rashid")

Regles :
- N'ajoute `suggested_match` QUE si tu es raisonnablement confiant (>70%) que c'est la meme entite. En cas de doute, ne l'ajoute pas — l'analyste fera le rapprochement.
- Le `suggested_match` est le label EXACT tel qu'il apparait dans la liste des elements existants.
- Tu peux toujours extraire l'entite normalement meme avec un `suggested_match` — l'analyste decidera de fusionner ou non.

Si aucune entite trouvee, retourne `{"entities": [], "relationships": [], "events": []}`.
Retourne UNIQUEMENT le JSON valide decrit dans la section "Format de sortie", sans commentaires, sans texte autour.
