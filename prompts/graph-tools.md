# Outils de lecture du dossier

Une section `## nom` par outil : sa description, envoyée au modèle avec le schéma des paramètres. La section `## where` complète select et filter quand ZeroNeurone peut évaluer une requête. La section `## conventions` est destinée au prompt système de la discussion ; `## datalake` la complète quand le dossier a un DataLake. Les outils `lake_…` ne sont proposés qu'avec un DataLake. Le texte placé avant la première section n'est envoyé nulle part.

## conventions

Identifiants : `e12` élément, `v3` événement, `s2` ensemble. Un paramètre qui attend un élément accepte aussi un libellé exact.

## datalake

Identifiants des DataLakes : `d4` élément, `k9` lien. Le dossier peut avoir son DataLake et des référentiels (DataLakes partagés entre dossiers), nommés dans les repères ; celui que l'analyste a affiché dans sa vue y est marqué « affiché dans la vue de l'analyste » : sans autre indication, la question porte d'abord sur lui (paramètre lake) ; avec plusieurs, chaque ligne porte le nom du sien (lake). Un élément du graphe copié d'un DataLake (in_graph) et sa ligne sont le même objet. Un paramètre lake_ qui attend un élément accepte aussi `d4`, un élément du graphe copié d'un DataLake (`e12`) ou un libellé. Les lignes d'un même site (même libellé, même position) forment une seule entrée : rows en donne le nombre, other_ids les autres identifiants, common leurs propriétés communes, varies les valeurs distinctes des autres ; nomme le site une fois par son libellé. Les nombres se lisent dans les champs de comptage, jamais dans shown (ce qui est affiché) : found (lignes trouvées ; found_at_least, un minimum, quand la lecture est partielle), sites (lieux distincts), total (lignes répondant à une requête). Pour « combien », donne les lignes et les sites.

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

## lake_search

Cherche dans les DataLakes, les lignes nombreuses que le graphe ne contient pas : éléments (par défaut) ou liens (in: "links"), par texte (nom, numéro, identifiant), les plus pertinents d'abord. lake restreint à un DataLake, par son nom. Un élément déjà copié dans le graphe porte in_graph. À utiliser quand find ne trouve pas un nom ou un numéro.
Exemple : {"query": "06 12 34 56 78", "limit": 5}

## lake_get

Fiche d'une ligne du DataLake : élément (libellé, catégorie, date, position, source, notes, propriétés, correspondants les plus fréquents et leur nombre total) ou lien (`k9` : ses deux bouts, date, type, propriétés).
Exemple : {"id": "d4"}

## lake_near

Lignes localisées des DataLakes à moins de km kilomètres d'un point, les plus proches d'abord, avec leur distance, regroupées par site. found et sites comptent tout le rayon, results n'en montre que limit. kind restreint à une catégorie (celle des lignes, ex. « Antenne Relais ») ; lake à un DataLake. Le point vient d'un résultat d'outil (geo d'une ligne ou position d'un élément), ou des coordonnées d'un lieu public (voir les consignes).
Exemple : {"lat": 46.62, "lng": -0.27, "km": 10, "kind": "Antenne Relais", "limit": 30}

## lake_contacts

Correspondants d'un élément du DataLake, les plus reliés d'abord : nombre de liens, premier et dernier, sens (out : de l'élément vers le correspondant, in : l'inverse), sur une période si from ou to. Donne le nombre total de correspondants.
Exemple : {"id": "d4", "from": "2024-03", "to": "2024-06", "limit": 15}

## lake_links

Liens du DataLake entre deux éléments, dans les deux sens, les plus anciens d'abord : date et heure, type, sens (a→b ou b→a), et leurs propriétés (quelques-unes, abrégées : lake_get sur le lien les donne toutes). Filtrable par période et par type de lien.
Exemple : {"a": "d4", "b": "d17", "from": "2024-05", "limit": 20}

## lake_activity

Activité d'un élément du DataLake dans le temps : ses liens datés comptés par tranches égales de la période (toute son activité par défaut), avec le pic. first et last : la date de son premier et de son dernier lien, quelle que soit la période.
Exemple : {"id": "d4", "buckets": 12}

## lake_query

Requête ZNQuery sur les DataLakes (ou celui nommé par lake), comme le panneau Requête : éléments par défaut, liens avec type = "link". Les index qui manquent sont construits par ZeroNeurone, comme le fait le panneau (quelques secondes sur un gros DataLake) ; une requête que seule une lecture complète servirait est refusée, avec la raison. Renvoie total (toutes les lignes qui répondent) et une page de lignes (read), regroupées par site (shown entrées). Pour compter des lignes (« combien de… »), c'est l'outil : total est le compte exact, lake_search n'en donne pas. Pour classer (les plus, les moins, par valeur ou par élément), utilisez lake_group. Les liens rendus portent leurs propriétés (quelques-unes) ; une requête de liens lit ceux d'un bout nommé (from.label ou to.label), d'une période ou d'un lieu, puis vérifie les autres conditions, propriétés des liens comprises ("Nom de la propriété" = "valeur", le nom exact tel que lake_links ou lake_get le montre). Dans une requête de liens, type sert seulement à type = "link" : le type d'un lien (le champ type des liens rendus) se filtre par label (label = "…" ou label CONTAINS "…"). Une condition sur un champ que les liens n'ont pas ne trouve rien, sans erreur. Pour une distance à un point, utilisez lake_near.
Exemples : {"query": "label CONTAINS \"Martin\""} · {"query": "operateur = \"FREE MOBILE\" AND NOT departement IN (\"971\", \"972\", \"973\", \"974\", \"976\")", "limit": 1} · {"query": "type = \"link\" AND from.label = \"Martin\" AND date >= \"2024-03-01\""} · {"query": "type = \"link\" AND to.label = \"Société X\" AND label CONTAINS \"gérant\""}

## lake_group

Classement par compte sur les DataLakes (ou celui nommé par lake), par les index, sans lire les lignes : les plus nombreux d'abord, ou les moins nombreux avec order "fewest". Deux formes, l'une ou l'autre :
- field : les éléments par valeur d'un champ (tag, label, source ou une propriété), ceux que trouve query (ZNQuery sur les éléments) ou tous ; groups donne chaque valeur et son nombre d'éléments.
- end : les liens par élément à ce bout ("from" ou "to"), de type type seulement s'il est donné (écrit exactement) ; elements donne chaque élément (identifiant, libellé) et son nombre de liens. Pour classer des éléments par le nombre d'éléments qui leur sont reliés (le lieu qui en réunit le plus ou le moins) : end, du côté où ils sont.
tied_with_first : nombre de valeurs ou d'éléments à égalité avec le premier (more_tied : peut-être davantage) ; s'il dépasse 1, dis qu'il y a égalité et combien, ne présente pas le premier comme le seul. Avec end, un élément sans aucun lien de ce côté n'est dans aucun groupe : le moins nombreux est parmi ceux qui en ont au moins un. distinct_values / elements_with_links : nombre de groupes ; counted / links_counted : lignes comptées.
Exemples : {"end": "to", "order": "fewest", "limit": 5} · {"field": "operateur", "query": "departement = \"79\""} · {"end": "to", "type": "membre", "limit": 10}

## where

where : requête ZeroNeurone. Forme : <champ> <opérateur> <valeur>. Champs : label, tag, ou le nom d'une propriété, entre guillemets s'il contient des espaces ou une apostrophe ("Date de début"). Pour le type d'élément, utilisez le paramètre type plutôt que where. La valeur est toujours un texte, un nombre ou une date : pour comparer deux propriétés entre elles, utilisez compare. Opérateurs : = != > < CONTAINS STARTS IN, et EXISTS ou NOT EXISTS sans valeur. Combinaisons : AND, OR, NOT, parenthèses.
Exemples : {"where": "tag = \"Niort\" AND ville = \"Niort\""} · {"where": "label CONTAINS \"Dupont\""} · {"where": "email EXISTS"}
