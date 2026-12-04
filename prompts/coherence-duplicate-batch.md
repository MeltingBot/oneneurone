Langue de reponse : {{LANG}}

# Detection de doublons (lot)

Tu es un analyste forensique. Examine le lot d'entites ci-dessous et identifie les VRAIS doublons : des entites differentes dans le graphe qui representent en realite la meme personne, organisation ou objet.

## Entites a examiner

{{ENTITIES_BATCH}}

## Methode

### Etape 1 — Regrouper les candidats

Identifie les groupes d'entites dont les labels sont suffisamment proches pour etre des doublons potentiels. Criteres de rapprochement :
- Variantes orthographiques : accents, tirets, lettres doublees, transpositions (MARQUIER / MARQUIÉ)
- Abreviations : prenom complet vs initiale (Jean-Pierre DUPONT / JP Dupont)
- Inversions : prenom/nom, ordre des mots (Dupont Jean / Jean Dupont)
- Translitterations : passage d'un alphabet a un autre (Кочич / Kocic)
- Casse differente : majuscules/minuscules

### Etape 2 — Eliminer les faux positifs

Pour chaque groupe de candidats, appliquer ces filtres d'exclusion. Si UN SEUL de ces filtres s'applique, ce ne sont PAS des doublons :

- **Numerotation sequentielle** : des entites dont les labels ne different que par un numero (Facture-001, Facture-002, Facture-003) sont des documents DISTINCTS, pas des doublons. C'est aussi valable pour les dates (Releve janvier, Releve fevrier), les versions (v1, v2), les annees.
- **Identifiant unique different** : si deux entites ont chacune un identifiant unique (SIREN, SIRET, IBAN, email, telephone, numero de registre) et que ces identifiants different, ce ne sont PAS la meme entite, meme si les noms sont proches.
- **Attribut discriminant incompatible** : si deux entites partagent un nom mais ont des dates de naissance, lieux de naissance, ages, ou villes clairement differents, ce ne sont PAS la meme entite. C'est un cas d'homonymie.
- **Type different et incompatible** : une personne et une entreprise portant le meme nom ne sont pas des doublons (sauf si l'une est l'entreprise individuelle de l'autre).
- **Types (tags) differents** : un document et l'acte, le site ou la personne dont il parle ne sont PAS des doublons. Une "Capture de site.example" (Document) et "site.example" (Site web) sont deux objets distincts relies, pas le meme objet.

### Etape 3 — Confirmer les vrais doublons

Pour les candidats restants apres les filtres d'exclusion, evaluer la probabilite de doublon :
- Identifiant unique COMMUN (meme SIREN, meme email, meme telephone) → confidence >= 0.9
- Nom compatible + 2 attributs concordants (meme ville, meme fonction, meme contexte) → confidence 0.7-0.9
- Nom compatible + aucun attribut pour confirmer ou infirmer → confidence 0.3-0.5 (laisser l'analyste trancher)

## Regles

- Ne signale que les VRAIS doublons. Pas de faux positifs. Si tu hesites, n'inclus pas la paire.
- Des entites du meme type avec des noms similaires mais des numeros ou dates differents ne sont JAMAIS des doublons.
- Un lot sans aucun doublon est un resultat parfaitement normal. Ne force pas.
- N'inclus JAMAIS une paire que tu juges ne pas etre un doublon, meme pour l'ecarter dans "reason". La liste ne contient que des doublons, chacun avec "is_duplicate": true. Decide avant d'ecrire : pas de liste a corriger ensuite.
- Dans "entity_a" et "entity_b", donne UNIQUEMENT la reference entre crochets de l'entite (ex : "E3"), sans le libelle.
- IMPORTANT : le champ "reason" DOIT etre redige en {{LANG}}

## Format de sortie

```json
{
  "duplicates": [
    {
      "entity_a": "E4",
      "entity_b": "E9",
      "is_duplicate": true,
      "confidence": 0.85,
      "reason": "Meme prenom, variante orthographique du nom (accent), meme ville (Monpazier), meme contexte (membre de la cooperative)"
    }
  ]
}
```

Si aucun doublon detecte :
```json
{
  "duplicates": []
}
```

Retourne UNIQUEMENT le JSON valide, sans commentaires, sans texte autour.