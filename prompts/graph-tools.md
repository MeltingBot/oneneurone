# Outils de lecture du dossier

Une section `## nom` par outil : sa description, envoyée au modèle avec le schéma des paramètres. La section `## where` complète select et filter quand ZeroNeurone peut évaluer une requête. La section `## conventions` est destinée au prompt système de la discussion. Le texte placé avant la première section n'est envoyé nulle part.

## conventions

Identifiants : `e12` élément, `v3` événement, `s2` ensemble. Un paramètre qui attend un élément accepte aussi un libellé exact.

## find

Cherche des éléments par libellé, par valeur (téléphone, email, IBAN…) ou par nom de propriété (« IBAN » renvoie les éléments qui en ont un), tolérant aux fautes. Renvoie les meilleurs candidats et le nombre total de résultats ; quand ils ne sont pas tous affichés, un ensemble set qui les contient tous.
Exemple : {"query": "Dupont", "type": "personne", "limit": 5}

## get

Fiche complète d'un élément, en un appel : toutes ses propriétés ; ses relations par libellé de lien (nombre, sens, types reliés, exemples, dates) ; sa géographie (position, voisins localisés, distances, plus proches et plus éloigné) ; sa temporalité (dates, événements, dates de ses liens par année). Son nombre de liens et la distance médiane de ses voisins sont accompagnés de la médiane des éléments de son type (degree_type_median, type_median) : comparez-les avant de qualifier une valeur de faible, proche ou élevée. À appeler en premier pour toute question sur un élément.
Exemple : {"id": "e12"}

## links

Liste les liens d'un élément, triés par date : le voisin, le libellé et le sens du lien, sa date, et les propriétés demandées de chaque voisin. Pour une propriété datée (date d'adhésion…), donne l'écart en jours avec la date du lien et un résumé sur tous les liens. Quand l'élément et ses voisins sont localisés, donne la distance de chaque voisin et un résumé des distances sur tous les liens. À utiliser pour rapprocher les liens d'un élément d'une caractéristique de ses voisins.
Exemple : {"id": "e4", "link_label": "soigné par", "props": ["Date d'adhésion"], "limit": 60}

## neighborhood

Voisins d'un élément avec le libellé du lien. depth 2 ajoute les voisins des voisins. Les éléments génériques (très reliés, sans valeur d'enquête) sont laissés de côté, sauf include_hubs.
Exemple : {"id": "e12", "depth": 1, "link_label": "gérant de", "limit": 10}

## timeline

Événements datés, triés, d'un élément, d'un ensemble ou du dossier entier, sur une période.
Exemple : {"target": "s2", "from": "2025-03", "to": "2025-04", "limit": 20}

## path

Plus court chemin entre deux éléments, sans passer par les éléments génériques.
Exemple : {"from": "e12", "to": "SCI Les Tilleuls", "max_length": 4}

## compare

Compare deux éléments : propriétés de même valeur, de valeurs différentes, et propres à un seul des deux, tags communs, liens directs entre eux, voisins communs (nombre, types, exemples avec les liens de chaque côté, et un ensemble shared_set qui les contient tous, à analyser avec stats ou filter). À utiliser pour savoir ce que deux éléments ont en commun.
Exemple : {"a": "e4", "b": "Nadia Bensaïd"}

## intermediaries

Éléments placés sur les chemins courts entre deux ensembles (ou deux éléments), classés par nombre de chemins, avec les liens qu'ils portent de chaque côté quand ils sont reliés directement aux deux. 2 000 éléments au plus par ensemble.
Exemple : {"from_set": "s1", "to_set": "s2", "max_length": 3, "limit": 10}

## select

Crée un ensemble d'éléments selon des critères (type, tags, période, where, compare). Renvoie sa taille, sa répartition et un échantillon, jamais la liste complète.
compare : compare deux propriétés d'un même élément ; les éléments sans l'une des deux sont écartés. Les valeurs sont comparées comme des dates, sinon des nombres.
Exemples : {"type": "organisation", "tags": ["Niort"], "from": "2025"} · {"type": "personne", "compare": {"a": "Date de début", "op": "<", "b": "Date de naissance"}}

## filter

Restreint un ensemble existant avec les mêmes critères que select (dont compare). Crée un nouvel ensemble.
Exemple : {"set": "s1", "type": "personne", "from": "2025-01", "to": "2025-06"}

## expand

Ajoute à un ensemble les voisins de ses éléments, sans passer par les éléments génériques sauf include_hubs. Crée un nouvel ensemble.
Exemple : {"set": "s1", "depth": 1, "link_label": "titulaire"}

## combine

Union, intersection ou différence de deux ensembles. Crée un nouvel ensemble.
Exemple : {"set_a": "s1", "set_b": "s3", "op": "intersection"}

## rank

Classe les éléments d'un ensemble : degree (nombre de liens), betweenness (position de passage), events (nombre d'événements), sources (nombre de sources), ou property (valeur numérique de la propriété nommée dans property). per_link: true rapporte la valeur au nombre de liens de l'élément (montant par lien, quantité par relation). Renvoie aussi la médiane de l'ensemble, pour situer les valeurs.
Exemples : {"set": "s1", "metric": "degree", "limit": 10} · {"set": "s1", "metric": "property", "property": "Montant", "per_link": true}

## stats

Répartition d'un ensemble par type, tag, year, month ou property:<nom>. by: "shared" cherche ce que les membres ont en commun : pour chaque propriété, les valeurs partagées par plusieurs d'entre eux.
Exemples : {"set": "s1", "by": "property:ville"} · {"set": "s1", "by": "shared"}

## where

where : requête ZeroNeurone. Forme : <champ> <opérateur> <valeur>. Champs : label, tag, ou le nom d'une propriété, entre guillemets s'il contient des espaces ou une apostrophe ("Date de début"). Pour le type d'élément, utilisez le paramètre type plutôt que where. La valeur est toujours un texte, un nombre ou une date : pour comparer deux propriétés entre elles, utilisez compare. Opérateurs : = != > < CONTAINS STARTS IN, et EXISTS ou NOT EXISTS sans valeur. Combinaisons : AND, OR, NOT, parenthèses.
Exemples : {"where": "tag = \"Niort\" AND ville = \"Niort\""} · {"where": "label CONTAINS \"Dupont\""} · {"where": "email EXISTS"}
