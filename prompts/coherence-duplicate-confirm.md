Langue de reponse : {{LANG}}

Ces deux entites sont-elles probablement la meme personne ou organisation ?

Entite 1 : "{{LABEL_1}}"
Proprietes : {{PROPERTIES_1}}

Entite 2 : "{{LABEL_2}}"
Proprietes : {{PROPERTIES_2}}

## Methode de comparaison

Procede dans cet ordre :

1. **Noms** : compare les labels. Considere comme compatibles : les variantes orthographiques (accents, tirets, lettres doublees, transpositions), les abreviations, les inversions prenom/nom, les translitterations. "MARQUIER" et "MARQUIE" sont compatibles. "Jean-Pierre DUPONT" et "JP Dupont" sont compatibles. "Sophie MARTIN" et "Marc MARTIN" ne le sont PAS (prenom different).

2. **Identifiants uniques** : si les deux entites partagent un identifiant unique (SIREN, SIRET, IBAN, email, telephone, numero de registre, pseudo), c'est un doublon quasi certain (confidence >= 0.9), meme si les noms different legerement.

3. **Attributs discriminants** : compare les attributs qui distinguent deux personnes portant le meme nom : date de naissance, lieu de naissance, adresse, ville, age, fonction. Si un attribut discriminant est present dans les deux entites et differe clairement (ex : ne en 1958 vs ne en 1987, Lille vs Bordeaux), ce ne sont PAS la meme entite, meme si le nom est identique.

4. **Contexte** : si les noms et attributs discriminants sont absents ou insuffisants, considere le contexte (tags, relations, role dans l'enquete). Deux entites avec le meme nom mais des roles incompatibles (une victime et un suspect) ne sont PAS necessairement la meme entite.

## Regles

- Un homonyme avec des attributs discriminants differents n'est PAS un doublon
- Une variante orthographique avec des attributs compatibles EST probablement un doublon
- En cas de doute (pas assez d'attributs pour trancher), retourne `is_duplicate: true` avec une `confidence` basse (0.3-0.5) pour que l'analyste tranche
- Ne conclus jamais a un doublon uniquement sur la base d'un nom courant sans attribut de corroboration

Reponds UNIQUEMENT en JSON :
```json
{
  "is_duplicate": true,
  "confidence": 0.0,
  "reason": "explication courte en {{LANG}}"
}
```