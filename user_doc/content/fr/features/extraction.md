---
title: "Extraction d'entites"
weight: 2
---

# Extraction d'entites (NER)

Le Neurone extrait automatiquement les entites (personnes, organisations, lieux, etc.) et leurs relations depuis vos documents. L'analyste valide chaque extraction avant insertion dans le graphe.

## Principe

1. **Vous selectionnez** des elements dans le graphe (ceux qui contiennent du texte : notes, fichiers attaches)
2. **Le Neurone extrait** les entites, relations et evenements via NER (Named Entity Recognition)
3. **Vous validez** chaque entite : accepter, rejeter ou fusionner avec un element existant
4. **Les entites validees** sont inserees dans le graphe avec le tag de leur type (ex. `Personne`) et le tag `source:neurone`

## Lancer une extraction

### Depuis le menu contextuel

1. Selectionnez un ou plusieurs elements dans le graphe
2. Clic droit > **Extraire les entites**
3. Le panneau Extraction s'ouvre dans le Cortex

### Depuis un fichier

1. Dans l'onglet Extraction, deposez un fichier (PDF, TXT ou MD) dans la zone de drop
2. Le Neurone analyse le document et classifie automatiquement son type
3. L'extraction demarre sur le contenu du fichier

### PDF scannes (OCR)

{{< hint info >}}
Si un PDF ne contient pas de couche texte (scan), le Neurone le detecte et propose un **OCR via le LLM** (necessite un modele vision comme GPT-4o ou Claude).
{{< /hint >}}

## Types d'entites detectes

| Type | Exemples |
|---|---|
| Personne | Noms, prenoms, pseudonymes |
| Organisation | Entreprises, associations, administrations |
| Lieu | Villes, adresses, pays |
| Vehicule | Plaques d'immatriculation |
| Document | Numeros de passeport, cartes d'identite |
| Compte | IBAN, numeros de compte |
| Telephone | Numeros de telephone, fax |
| Email | Adresses email |
| Evenement | Dates, reunions, transactions |

## Tags appliques

Chaque element cree par l'extraction recoit deux tags :

1. **Le tag de son type**, rattache aux tags du **Tag Manager** de ZeroNeurone : le type `personne` devient `Personne`, `vehicule` devient `Véhicule`, `compte` devient `Compte bancaire`. La comparaison ignore la casse et les accents. Si aucun tag existant ne correspond, le type est conserve tel quel (ex. `infraction`).
2. **`source:neurone`**, pour identifier les elements issus du Neurone.

Le tag du type est place en premier : c'est lui qui donne a l'element l'**icone, la forme et la couleur** definies dans le Tag Manager.

{{< hint info >}}
Pour choisir vous-meme le tag associe a un type (ex. `personne` -> `Suspect`, `ioc` -> `IoC`), utilisez l'onglet **Tags** des parametres du Neurone. Voir [Configuration]({{< relref "configuration" >}}).
{{< /hint >}}

## Provenance des pieces

Deux options, sous la liste des entites extraites, gardent la trace du document d'origine. Elles sont cochees par defaut et se combinent :

- **Lien vers media** : cree une relation `extrait de` entre l'element du media et l'entite.
- **Media en source** : ecrit le document dans le champ **Source** de l'element, sous forme de lien : `[Piece 12](asset:3fa1c2d9)`. Dans le panneau de detail, **Piece 12** est cliquable et ouvre l'apercu du document.

Le lien est cliquable si le document est joint au dossier (fichier attache a un element, ou option **Conserver les fichiers source** cochee au depot). Sinon, le libelle s'affiche grise. Les sources issues des notes d'un element s'ecrivent `Notes [on:3fa1c2d9]`, sans lien. Avec une version de ZeroNeurone anterieure a la 2.62, toutes les sources s'ecrivent sous cette forme ; elles passent au format lien la prochaine fois que la piece est citee.

Le code (apres `asset:` ou entre crochets) identifie le document par son contenu : un meme fichier garde le meme code, qu'il soit depose dans le panneau ou joint au dossier, et apres un export/import. Quand une entite est retrouvee dans une autre piece (fusion), la nouvelle piece s'ajoute sur une nouvelle ligne (les champs ecrits auparavant avec ` ; ` restent reconnus). Le champ Source liste ainsi toutes les pieces qui citent l'element. Les relations et les evenements suivent la meme regle : une relation ou un evenement deja present n'est pas recree, la nouvelle piece est ajoutee a sa source.

Quand plusieurs documents sont extraits ensemble, chaque entite n'est rattachee qu'aux documents dont le texte la cite.

### Reference de la piece

Depliez la liste des sources (en haut du panneau) pour donner a chaque document une **reference** : `piece 12`, `scelle 3`, `releve BNP mars 2026`... Elle remplace le nom du fichier dans le champ Source. La reference est conservee dans le dossier : elle est reprise a chaque nouvelle extraction du meme document, et met a jour les sources ecrites auparavant sous le nom du fichier.

### Avec MarkNeurone (ZeroNeurone 2.64+)

Lorsque le plugin MarkNeurone est installe, la source pointe vers le **passage** du document plutot que vers le document entier : `[Piece 12 p.3](mn:1a2b3c4d)`. Un clic ouvre le lecteur de MarkNeurone sur le passage, surligne. MarkNeurone cherche lui-meme le passage, sans modele de langue :

- pour un element, son nom tel qu'il est ecrit dans le document ;
- pour une relation, les mots qui vont du nom d'un element a celui de l'autre, dans une meme phrase ;
- pour un evenement, les mots qui vont du nom de l'element a la date, dans une meme phrase, ou a defaut la seule phrase du document qui porte cette date.

Si le passage n'est pas trouve (nom reformule par le modele, page numerisee non reconnue), la source reste au niveau du document. Les entites validees une par une donnent un passage valide ; celles acceptees par **Accepter auto** donnent un passage **a verifier**, a valider ou rejeter dans MarkNeurone.

Le lecteur de MarkNeurone propose aussi **Extraire avec OneNeurone**, pour le document entier ou pour la selection : le panneau Cortex s'ouvre sur ce texte, et la validation se fait ici comme d'habitude. Ce bouton n'apparait que si le mode One est actif.

Une nouvelle extraction (depuis le lecteur ou le menu contextuel) remplace les resultats affiches. S'il reste des entites non traitees, une confirmation est demandee : **Remplacer** les retire du panneau, **Annuler** garde l'extraction en cours.

## Panneau de validation

Pour chaque entite extraite, le panneau affiche :

- **Nom** et **type** de l'entite
- **Score de confiance** (0-100%)
- **Contexte** : l'extrait de texte d'ou provient l'entite
- **Proprietes** detectees (adresse, telephone, etc.)
- **Similaire a** : si un element existant dans le graphe a un nom proche
- **LLM : Similaire a** : si le LLM a identifie une correspondance semantique avec un element existant (diminutif, alias, ordre inverse, etc.)

### Actions par entite

- **Accepter** : cree un nouvel element dans le graphe. S'il est long, le label est affiche en entier : l'element est agrandi en consequence
- **Rejeter** : ignore l'entite
- **Fusionner** : ouvre le dialogue de fusion (toujours disponible, meme sans doublon detecte)

### Actions groupees

- **Accepter auto >= 80%** : accepte automatiquement toutes les entites avec un score de confiance >= 80% **et sans doublon detecte**

## Relations detectees

Le Neurone detecte egalement les relations entre entites :

- Relations directes mentionnees dans le texte (*"Dupont est le directeur de Acme Corp"*)
- Relations temporelles (*"reunion du 15 mars entre A et B"*)
- Relations de propriete (*"le vehicule de Dupont"*)

Les relations en doublon (meme label, memes elements aux deux bouts) sont detectees automatiquement et ne sont pas recreees, meme avec des accents differents (`"corps decouvert dans"` = `"corps découvert dans"`).

## Evenements detectes

Les evenements temporels sont extraits avec :

- Date (et date de fin si applicable)
- Label descriptif
- Entite associee
- Geolocalisation (si mentionnee)

## Detection de doublons

Le Neurone utilise une approche multi-couche pour detecter les correspondances avec les elements existants :

### 1. Correspondance LLM (semantique)

Lors de l'extraction, le Neurone fournit la liste des elements existants au LLM. Celui-ci peut alors signaler des correspondances semantiques que les algorithmes ne detectent pas :

- **Diminutifs et alias** : "Ced'" -> "Cedric Dupont"
- **Ordre inverse** : "Duss Jean-Pierre" -> "Jean-Pierre Duss"
- **Translitterations** : "Vladimir" -> "Volodymyr"
- **Abreviations** : "BNP" -> "BNP Paribas"
- **Noms de famille seuls** : "Dupont" -> "Jean Dupont"

Ces correspondances sont marquees "LLM" dans le panneau.

### 2. Correspondance algorithmique

Si le LLM ne signale rien, le Neurone applique une comparaison combinee :

- **Normalisation Unicode** (NFD + suppression diacritiques) : "Müller" = "Mueller"
- **Distance de Levenshtein** : pour les fautes d'orthographe et variations courtes
- **Similarite par tokens** (Jaccard) : pour les inversions de mots, ordre des prenoms/noms
- **Score combine >= 50%** : signale un doublon potentiel, l'analyste tranche

### 3. Correspondance exacte

Apres normalisation, si le label est strictement identique a un element existant, la correspondance est automatique (score 100%).

## Fusion differentielle

Le dialogue de fusion fonctionne en deux etapes :

### Etape 1 : Choisir la cible

- **Suggestions** : les correspondances LLM et algorithmiques pre-detectees, classees par pertinence
- **Recherche libre** : un champ pour chercher manuellement un element du graphe
- **Creer un nouvel element** : si aucune correspondance ne convient

### Etape 2 : Fusion champ par champ

Pour chaque champ de l'entite extraite, vous decidez ce qui est integre dans l'element existant :

- **Label** : remplacer le label existant ou le conserver
- **Proprietes** : cocher les nouvelles proprietes a ajouter. Pour une propriete deja presente avec une autre valeur, choisir **Garder l'existante**, **Remplacer** ou **Conserver les deux** (les deux valeurs restent sur l'element, sous le meme nom)
- **Tags** : ajouter les nouveaux tags (les existants sont conserves). Le tag du type est propose selon les memes regles que pour une creation
- **Notes** : ajouter le contexte d'extraction aux notes existantes
- **Date** : remplacer la date existante
- **Geolocalisation** : remplacer la geolocalisation existante

La piece d'origine est toujours ajoutee a la source de l'element, et la relation `extrait de` creee si l'option est cochee (voir [Provenance des pieces](#provenance-des-pieces)).

Aucun champ n'est modifie sans votre validation explicite. Vous pouvez aussi confirmer la fusion sans rien cocher : l'entite extraite sera juste associee a l'element existant (utile pour creer les relations/evenements vers cet element).
