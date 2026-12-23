# Changelog

## 1.8.0 — 2026-12-23

### Nouveautés

- Rapport : les dernières consignes de génération sont gardées avec les préférences du dossier et reprises à l'ouverture suivante, quel que soit le registre. Les consignes du dialogue et celles du rapport ne s'effacent plus l'une l'autre.
- Export : les consignes du rapport et du dialogue partent avec le ZIP du dossier (`oneneurone/prefs.json`) et reviennent à l'import ; un dossier qui a déjà les siennes les garde.

### Correctifs

- Fenêtre de contexte : Claude 4.6+ et Claude 5 (1M annoncés), ainsi que GPT-5 (hors variantes `-chat`), lisent jusqu'à 400K tokens par requête au lieu de 200K et 128K. C'est un plafond de coût : au-delà, un très gros dossier reste découpé en sections. Une fenêtre annoncée par le serveur ou le déploiement garde la priorité.
- Rapport « Détaillé » non tronqué : avec Claude 5 et GPT-5, le rapport et ses sections prennent toute la sortie du modèle (128K) ; seuls les tokens produits sont facturés. Claude 5 garde aussi son budget de sortie, réflexion comprise.
- Rapport : Annuler arrête vraiment la génération en cours ; ses morceaux n'arrivent plus dans la suivante.
- Rapport : une référence `[[Libellé\|id]]` dans un tableau ne laisse plus de barre oblique ; le libellé reste relié à son élément.

## 1.7.0 — 2026-12-06

- OneNeurone est distribue sous la licence EUPL-1.2 (fichier `LICENSE`).

## 1.6.0 — 2026-11-04

### Nouveautes

- Analyse entre dossiers, memes entites : un identifiant est reconnu quel que soit le nom de la propriete, a sa forme (adresse e-mail, URL, domaine, adresse IP, IBAN, portefeuille crypto, numero de 8 chiffres ou plus comme un telephone, un SIREN ou un RPPS), ou parce que la propriete a des valeurs presque toutes differentes (un numero d'adherent) ou un nom qui le dit (adresse, telephone, pseudo...), accents et majuscules ignores. Le nom d'un element compte aussi : le meme element e-mail ou IP dans deux dossiers est rapproche, et une valeur element d'un cote, propriete d'un compte de l'autre, aussi. Les dates, nombres, choix, textes longs, valeurs de remplissage ("N/A", "inconnu", "0000 0000") et valeurs portees par plus de 5 % d'un dossier ne comptent pas ; une valeur partagee par beaucoup d'elements (un IBAN utilise par 60 adherents) compte.
- Noms compares sans l'ordre des mots, le "@" initial ni la forme juridique : "DUBOIS Marc" et "Marc Dubois", "@pseudo" et "pseudo", "KESTREL DIGITAL" et "Kestrel Digital SAS".
- Deux elements de noms proches sont une meme entite probable quand un identifiant le montre (le leur ou celui d'un voisin), une meme entite possible quand seul un voisin peu relie, deja meme entite probable, le suggere ; sinon des homonymes possibles. Les memes entites passent avant les homonymes dans la limite des 1 000 correspondances par nom (sur deux grands dossiers, les correspondances gardees l'etaient jusqu'ici au hasard des egalites).
- Signal calcule : deux elements, un par dossier, relies a plusieurs memes entites probables (deux praticiens partageant des patients d'un dossier a l'autre). Il figure dans les resultats meme sans modele, et le modele le recoit ; leurs fiches passent en tete des donnees envoyees.
- Observations de l'IA verifiees : celles qui ne citent des elements que d'un seul dossier sont ecartees, leur nombre est indique ; un element cite absent du dossier indique, et une observation qui ne repose que sur des entites communes tres reliees (hopital, fournisseur), sont signales sous l'observation.
- Consigne de l'analyse entre dossiers : partir des signaux calcules, ne pas confondre homonymes et meme entite, une meme entite possible au conditionnel et jamais comme une seule personne, pas de chiffre absent des donnees, au moins deux dossiers par observation, pas d'observation sur une entite commune generique, au plus dix observations sans remplissage.

### Correctifs

- Analyse entre dossiers : une propriete dont la cle porte un accent ou plusieurs mots ("Téléphone", "Adresse cabinet", "N° adhérent") n'etait jamais rapprochee d'un dossier a l'autre ; seules des cles exactes sans accent ("telephone", "iban") l'etaient.

## 1.5.0 — 2026-11-02

### Nouveautes

- Discussion sur les grands dossiers : quand le dossier ne tient pas dans la fenetre du modele, le Neurone ne repond plus a partir d'un contexte coupe. Il consulte le dossier par des outils (recherche, fiche, voisins, chronologie, chemins, intermediaires, ensembles, classements, repartitions) et ne recoit que des resultats courts. Les dossiers qui tiennent dans la fenetre gardent le fonctionnement actuel ; en format texte, le contexte peut desormais occuper jusqu'a la moitie de la fenetre du modele (80 000 caracteres au moins, comme avant).
  - Chaque reponse garde le journal des appels d'outils et de ce qui a ete envoye au modele. Son affichage est une option (Configuration > Confidentialite > Journal des outils, desactivee par defaut) ; les journaux de toutes les conversations peuvent etre effaces au meme endroit, reponses conservees.
  - Les elements cites sont verifies : une reference absente des resultats des outils est signalee. Un bouton selectionne sur le canevas les elements proposes par la reponse.
  - Point d'acces distant : l'apercu montre les donnees de la question avant envoi ; la pseudonymisation s'applique a la question et a chaque resultat d'outil.
  - Critere `where` en langage de requete ZeroNeurone avec ZN 2.88.2+.
  - Appels d'outils natifs (compatibles OpenAI dont vLLM, Anthropic, Ollama) ; repli en JSON pour les modeles qui ne les gerent pas.
  - La longueur de reponse choisie et le mode hypothese s'appliquent.
  - Outils : comparaison de deux proprietes d'un meme element (par exemple une date d'adhesion anterieure a la naissance) ; ensembles de tous les resultats d'une recherche ou des voisins communs de deux elements ; valeurs partagees par plusieurs membres d'un ensemble, toutes proprietes confondues ; classement par une propriete chiffree, rapportee ou non au nombre de liens, avec la mediane de l'ensemble ; distance de chaque voisin dans la liste des liens ; dans la fiche d'un element, la mediane de son type pour le nombre de liens et la distance des voisins.

- Impulsions sur les grands dossiers : quand le dossier ne tient pas dans la fenetre du modele, l'analyse ne lui envoie plus un contexte coupe. Le code calcule des signaux sur tout le dossier (valeurs identifiantes partagees comme une adresse ou un IBAN, nombreux voisins communs entre deux elements du meme type, forte hausse des liens la derniere annee, voisins anormalement eloignes pour le type, propriete chiffree disproportionnee au nombre de liens) et le modele redige les impulsions a partir d'eux. Le modele ne recoit ni nom ni valeur, seulement des identifiants courts et des chiffres ; les vrais noms sont remis par le code. L'apercu montre ces signaux quand les impulsions sont la seule etape passant par le modele.

- Analyse avancee, controle des faits : les elements sont envoyes groupes par type, pour que le modele compare une valeur a celles des elements semblables, et un element a une seule propriete est controle (il en fallait trois). La consigne demande de signaler, selon les connaissances du modele et quelle que soit la langue du dossier, les valeurs dont le format ne correspond pas a ce qu'annonce la propriete (plaque, IBAN, numero d'entreprise, telephone...) et les elements impossibles.

- Rapport sur les grands dossiers : quand le dossier ne tient pas dans la fenetre du modele, la generation, la regeneration d'une section et la verification ne lui envoient plus un contexte coupe mais une matiere assemblee par le code : fiche du dossier, signaux calcules et fiches completes des elements les plus relies de chaque type pour la generation ; fiches des elements cites dans le texte pour la regeneration et la verification. Les identifiants internes que le modele recopierait sont remplaces par les noms. L'apercu montre cette matiere. Pour une generation, la matiere prend d'abord les elements deja cites dans le rapport en cours et dans les consignes, puis alterne elements des signaux, elements riches en contenu (notes, evenements, sources) meme peu relies, et elements les plus relies de chaque type ; le modele est prevenu qu'il s'agit d'une selection. Un onglet, un filtre ou une requete sur le canevas restreignent le perimetre.

- Rapport : longueur au choix dans les options (Court, Normal, Detaille), memorisee. Court et Normal sont des plafonds (800 et 2 000 mots) et non des objectifs : la regle de longueur du registre s'applique en dessous, sans remplissage. Sur un grand dossier, un rapport Court ou Normal part en une seule requete ; un rapport Detaille est redige section par section, chaque section avec la meme matiere et les sections deja ecrites, et l'apercu indique le nombre de requetes. Si la generation s'arrete en route (erreur ou arret), les sections deja redigees restent inserables.

- Analyse entre dossiers sur les grands dossiers : les donnees ne sont plus coupees a 16 000 tokens. Elles tiennent dans la fenetre du modele, en entier ou compactes quand c'est possible, sinon sous forme d'une fiche par dossier avec d'abord les elements qui ont une correspondance dans un autre dossier. La comparaison des noms est beaucoup plus rapide, sans correspondance manquee ; les correspondances par nom sont limitees aux 1 000 plus proches et la liste des resultats est affichee par pages. L'apercu avant envoi montre les donnees reelles (il etait vide).

- Analyse avancee : la fenetre d'options estime, avant lancement, le nombre de requetes et le volume envoye par chaque etape IA, recalcules quand on coche une etape ou un type. L'apercu montre, pour chaque etape, ce volume et son premier lot reel (et non plus tout le contexte du dossier, que les etapes n'envoient jamais d'un bloc).
- Analyse avancee, meme entite : sur un type trop grand pour une requete, seuls les elements qui partagent un identifiant (telephone, IBAN, e-mail, numero) ou un mot rare de leur nom sont envoyes a l'IA, par grappes entieres. Moins de requetes, et deux doublons ne sont plus separes dans des lots differents. Les dates ne servent jamais a rapprocher.

### Correctifs

- Grands dossiers (discussion, rapport, analyse entre dossiers) : les proprietes de type date etaient transmises avec un jour de moins (conversion en heure UTC). Les rapports generes sur un grand dossier avant ce correctif sont a reverifier sur les dates.

- Discussion sur les grands dossiers : un critere `type = "..."` dans une requete designe le type d'element (ZeroNeurone y lisait element ou lien) ; les appels d'outils dont le nom porte les arguments (Mistral) sont compris ; un ensemble vide rappelle qu'il ne prouve pas une absence.

- Impulsions sur les grands dossiers : les valeurs partagees ne sont plus toutes prises par une seule propriete. Une propriete apres l'autre, les valeurs partagees par le plus d'elements d'abord (jusqu'a 50 elements), avec leur nombre dans le dossier ; les dates ne comptent plus comme valeurs partagees.

- Analyse avancee, controle des faits : chaque relation tient sur une ligne et la fiche d'un element n'est envoyee qu'une fois par lot ; nettement moins de requetes sur un grand dossier. La synthese tient dans la fenetre du modele, incoherences les plus graves d'abord.

- Pseudonymisation : un jeton recopie par le modele sans ses zeros (ELEMENT_2 pour ELEMENT_02) est bien remplace par le vrai nom.

- Rapport genere : plus de sections vides. Les sections suivent le niveau de titre principal, les titres plus profonds restent des sous-titres de leur section, un titre "# Rapport" en tete n'est plus une section, et une section vide reprend comme sous-parties celles que le modele a ecrites au meme niveau apres elle, jusqu'au separateur suivant.

- Rapport sur un grand dossier : les identifiants internes recopies entre deux signes ("[(e12)]") ne laissent plus de nom en double, les noms ne sont lies qu'aux elements que le modele a vus (plus de lien vers un homonyme), et l'en-tete de la matiere precise que les chiffres du dossier portent sur tout le dossier.

- Analyse avancee, meme entite : une paire que le modele liste puis ecarte lui-meme n'est plus affichee comme doublon. Une liste finale du modele fait foi, et une paire marquee comme non doublon est ignoree.

- Dialogue : un nom d'element suivi, plus loin dans la reponse, d'un nom deja mis en lien n'etait pas cliquable. Tous les noms connus le sont.

### Changements

- Confidentialite : un point d'acces est local ou distant selon son adresse, et non plus selon le type de fournisseur. Seule une adresse de cette machine (`localhost`, `127.x.x.x`, `::1`) est locale par defaut. Un Ollama ou un LM Studio installe sur une autre machine (`192.168...`, serveur interne) est desormais traite comme distant : l'apercu avant envoi s'affiche et, si elle est activee, la pseudonymisation remplace les noms, ce qui peut degrader les reponses. Pour un serveur de confiance, choisir "Local" dans Configuration > Confidentialite > Point d'acces. Un changement d'adresse remet ce choix sur Automatique. Les services des fournisseurs (Anthropic, OpenAI, Mistral) ne peuvent pas etre declares locaux.
- `ON_PROVIDERS=locked` : `"scope": "local"` ou `"scope": "remote"` dans le bloc `provider` de `plugins/oneneurone.config.json` fixe la qualification, sans que l'utilisateur puisse la changer. Sans cette cle, l'utilisateur qualifie le point d'acces, distant par defaut.
- L'evenement `oneneurone:request` indique `remote` selon cette meme qualification.

## 1.4.1 — 2026-10-29

### Correctifs

- Filtres et requete ZeroNeurone : seuls les elements affiches sont envoyes au modele (dialogue, rapport, observations, coherence, analyse avancee), sans les elements relies de proche en proche. Liens envoyes : ceux trouves par la requete, sinon ceux entre deux elements affiches. L'indicateur du dialogue donne le nombre d'elements et de liens envoyes.
- Les elements masques a la main dans ZeroNeurone ne sont plus envoyes au modele.

## 1.4.0 — 2026-10-28

### Nouveautes

- Options de construction pour les hebergeurs qui imposent leur fournisseur :
  - `ON_PROVIDERS=locked` : un seul fournisseur compatible OpenAI, decrit par `plugins/oneneurone.config.json` (nom, adresse, modeles, lien pour obtenir une cle). L'adresse n'est pas modifiable, chaque utilisateur saisit sa propre cle. Les modeles dans le navigateur (WebLLM), la reconnaissance d'entites locale (GLiNER) et les autres fournisseurs ne sont pas dans le fichier livre. Sans `oneneurone.config.json`, rien n'est envoye.
  - `ON_CROSS_ANALYSIS=0` : sans l'analyse entre plusieurs dossiers.
- Chaque envoi a un modele emet l'evenement `oneneurone:request` (modele, taille envoyee, fournisseur distant ou non ; jamais le texte), pour les plugins de journal.

### Changements

- Quand ZeroNeurone suspend les modifications (verrou pose par un plugin, ZN 2.84+), aucun envoi au modele n'est fait : "Envoi suspendu : <raison>". Le test de connexion automatique attend lui aussi.

## 1.3.12 — 2026-10-25

### Nouveautes

- Le message "Fenetre du modele trop petite" peut etre ferme (impulsions, generation du rapport, dialogue). Il revient si une requete suivante est de nouveau reduite.

## 1.3.11 — 2026-10-25

### Changements

- Les noms similaires sont laisses au panneau Analyse de ZeroNeurone ("Doublons potentiels") : OneNeurone ne cherche plus de doublons par les noms, en mode Rapide comme en mode Avancee, et ne reprend plus ces paires en impulsions. Cela evite deux listes de doublons differentes.
- Analyse avancee : l'etape IA de doublons devient "Meme entite (IA)". Deux elements dont une meme propriete a des valeurs differentes (date de naissance, numero...) n'y sont pas signales : des homonymes ne sont pas la meme entite. Les valeurs sont comparees sans espaces, ponctuation, accents ni majuscules, et les proprietes de suivi (source, date de collecte, fiabilite, notes...) ne comptent pas.

## 1.3.10 — 2026-10-25

### Nouveautes

- Analyse avancee : une fenetre s'ouvre avant le lancement pour choisir les etapes IA (doublons, contradictions, synthese, impulsions IA) et les types d'elements a analyser, avec leur nombre. Une etape decochee ne fait aucun appel au modele ; un type decoche n'est analyse par aucune etape (utile pour ecarter des documents numerotes toujours signales en doublons). Les verifications sans IA tournent toujours. Les choix sont memorises par dossier et le resultat rappelle ce qui a ete laisse de cote.

### Correctifs

- Analyse avancee : la verification des contradictions n'envoie plus toutes les relations dans son premier lot (requete de 190 000 tokens pour une fenetre de 131 072). Chaque relation part une seule fois, et chaque lot tient dans la fenetre du modele. Un lot refuse par le serveur est coupe en deux et relance.
- La fenetre du modele est demandee au serveur (vLLM : max_model_len) ; sans reponse, 32 768 tokens sont supposes pour les serveurs auto-heberges.
- Analyse, rapport et dialogue : un contexte plus grand que la fenetre est reduit aux elements les plus connectes, et un avertissement indique combien d'elements n'ont pas ete envoyes. En JSON, le contexte trop gros passe au format texte.
- Analyse et rapport : le contexte au format texte n'est plus coupe a 80 000 caracteres quand la fenetre du modele est plus grande.

## 1.3.9 — 2026-10-25

### Correctifs

- vLLM et serveurs compatibles : quand les donnees envoyees plus le budget de sortie depassent la fenetre du modele, la requete est relancee une fois avec le budget de sortie qui tient, au lieu d'echouer. Si les donnees depassent seules la fenetre, ou s'il reste moins de 1 024 tokens pour la reponse, le message "contexte trop long" s'affiche.
- Configuration : la fenetre de contexte des modeles servis par vLLM est affichee.

## 1.3.8 — 2026-10-25

### Correctifs

- Ollama : une requete plus longue que la fenetre de contexte n'est plus envoyee. Ollama ne signale pas ce depassement : il supprime le debut de la requete (instructions, donnees du graphe) et repond quand meme, sur des donnees incompletes. Le message indique la taille estimee, la fenetre, et comment l'agrandir : augmenter "Budget tokens (sortie LLM)" dans la configuration du Neurone (fenetre = 2 x budget, 32 768 minimum), si le serveur a assez de memoire.

## 1.3.7 — 2026-10-25

### Nouveautes

- Les analyses suivent l'onglet ouvert dans ZeroNeurone : la coherence (doublons, contradictions, synthese), les observations algorithmiques et le contexte envoye au modele (chat, observations, rapport) ne portent que sur les elements de l'onglet. Les ilots des elements affiches restent dans l'onglet au lieu de ramener tout le dossier. Dans la vue "Tous", rien ne change.
- L'onglet Impulsions indique, comme le chat, sur combien d'elements porte l'analyse ; l'indication suit aussi les changements d'onglet.

### Correctifs

- Gros dossiers : l'analyse (rapide ou avancee) ne bloque plus la page. La recherche de doublons est 4 a 5 fois plus rapide et laisse la page reagir pendant le calcul.
- Erreurs du fournisseur (requete trop longue pour le modele, requete refusee) : un message clair, avec la reponse du serveur, s'affiche dans les impulsions, la generation et la regeneration de section du rapport, et l'extraction. Avant, elles n'apparaissaient que dans la console.
- Analyse avancee : un lot qui echoue n'est plus ignore en silence ; le resultat indique les etapes incompletes ("2 lot(s) sur 7 non analyse(s)") et les autres lots sont traites.
- Analyse avancee : Annuler arrete l'analyse au lieu d'enregistrer un rapport incomplet presente comme termine.

## 1.3.6 — 2026-10-21

### Nouveautes

- Le contexte suit les elements affiches dans ZeroNeurone, et non plus la seule requete : ceux que gardent a la fois les filtres du panneau Filtres (tags, recherche texte, confiance...) et la requete appliquee sur le canevas. Le chat, les observations et la generation de rapport travaillent sur ces elements et leurs ilots, comme pour la requete en 1.3.4. Sans filtre ni requete, tout le dossier est envoye, comme avant.
- Chat : la ligne au-dessus de la saisie indique "Contexte limite aux elements affiches", avec le nombre d'elements affiches et le nombre envoyes ; elle suit aussi les filtres.
- Necessite ZeroNeurone 2.71.0 ou plus recent pour les filtres. Avec ZeroNeurone 2.70.1, seule la requete est prise en compte, comme en 1.3.4.

## 1.3.5 — 2026-10-21

### Nouveautes

- Configuration du fournisseur : reglage "Effort de reflexion" (Par defaut du modele, Faible, Moyen, Eleve) pour Anthropic et OpenAI. Il s'applique a toutes les fonctions du Neurone (chat, rapports, observations, extraction, coherence...). Envoye seulement aux modeles qui l'acceptent : Claude 5 et suivants, Opus 4.5 et suivants, Sonnet 4.6 (`output_config.effort`), gpt-5, o1, o3, o4 (`reasoning_effort`). Ignore pour les autres. Plus l'effort est faible, plus les reponses sont rapides et moins la reflexion facturee est importante.

### Correctifs

- Claude 5 et suivants (Opus 5.5 reflechit toujours) et modeles de raisonnement OpenAI : la reflexion consommait tout le budget de sortie (4 096 jetons pour le chat) avant la moindre ligne de reponse, surtout en longueur Detaillee. Le budget de sortie de ces modeles est porte a 32 000 jetons au minimum, reflexion comprise. Ce n'est qu'un plafond : seuls les jetons produits sont factures.
- Quand toute la sortie est partie en reflexion, un message l'explique au lieu de conseiller un modele plus puissant.
- Les erreurs envoyees par le fournisseur au milieu d'une reponse (credit Anthropic epuise, quota OpenAI epuise, service surcharge...) s'affichent desormais au lieu d'une reponse vide, avec un message clair pour les cas les plus courants.

## 1.3.4 — 2026-10-21

### Nouveautes

- Requete ZN appliquee en filtre sur le canevas : le chat, les observations et la generation de rapport ne travaillent plus que sur les resultats de la requete et les elements qui leur sont rattaches par des liens, de proche en proche (leurs ilots). Les elements sans rapport avec les resultats ne sont pas envoyes au modele. Pour une requete sur des liens, les elements a leurs deux bouts servent de point de depart. Les resultats sont signales au modele. Sans filtre applique, rien ne change.
- Chat : une ligne au-dessus de la saisie indique quand le contexte est limite a la requete, avec le nombre de resultats et le nombre d'elements envoyes.
- Necessite ZeroNeurone 2.70.1 ou plus recent en plugin compile (acces a la requete active). Avec une version anterieure, tout le dossier est envoye, comme avant.

### Correctifs

- Metriques envoyees au modele : les noeuds centraux hors du perimetre (selection ou requete) ne sortent plus sous forme d'identifiants bruts.

## 1.3.3 — 2026-10-16

### Nouveautes

- Chat : longueur des reponses reglable depuis la barre d'outils (Court, Normal, Detaille). Court par defaut ; le choix est memorise.
- Chat : plus de tableaux, d'emojis ni de lignes de separation dans les reponses. Un tableau produit malgre tout s'affiche en liste lisible.
- Chat : un rappel de forme accompagne chaque question envoyee au modele, pour qu'il ne recopie pas la longueur et la structure de ses reponses precedentes.
- Mode hypothese : plus d'affaires, articles de loi ou statistiques cites hors du graphe, plus de recommandations adressees aux autorites.

### Correctifs

- Les dates envoyees au modele etaient decalees d'un jour (conversion en UTC) : une date du 18 septembre arrivait comme le 17, et les dates de proprietes partaient sous forme brute (`2026-05-03T22:00:00.000Z`). Toutes les dates sont desormais envoyees en heure locale, au format `AAAA-MM-JJ` (et `AAAA-MM-JJ HH:mm` pour les dates avec heure). Concerne le chat, la coherence, les observations, l'analyse croisee et l'affichage des candidats de fusion.
- Coherence et observations : le modele recoit la date du jour. Il ne considere plus les dates de l'annee en cours comme futures.
- Coherence : le type des elements (leurs tags) est transmis au modele, qui ne recevait que « ? ». Un document et l'acte ou le site dont il parle ne sont plus signales comme doublons.
- Coherence : les elements sont designes par des references courtes (E1, E2...) ; les doublons et contradictions renvoyes par le modele sont relies aux bons elements du graphe, et ceux qui ne correspondent a aucun element sont ecartes.
- Coherence : la synthese ne s'affiche plus dans un bloc de code, et le modele ne doit plus lister de « contradiction » qui n'en est pas une.
- Coherence : une paire d'elements sans aucun tag commun (un document et l'acte qu'il decrit, un site et sa societe) n'est plus proposee comme doublon, quoi qu'en dise le modele.
- Coherence : l'age calcule a la date du jour est fourni a cote de la date de naissance ; le modele ne signale plus de fausse incoherence age / date de naissance.
- Pseudonymisation (fournisseurs cloud) : les dates etaient prises pour des numeros de telephone et masquees (`TEL_02`), et un SIREN aussi. Le modele les declarait alors « non renseignees ». Les dates ne sont plus masquees ; le SIREN/SIRET est masque sous `IDENTIFIANT_NN` ; une societe taguee « Societe » est pseudonymisee comme organisation.
- Pseudonymisation : quand les donnees sont pseudonymisees, le modele est prevenu que les jetons (`PERSONNE_01`, `ELEMENT_04`...) remplacent des valeurs reelles et renseignees (chat, observations, rapports, analyse croisee).
- Coherence : avec un fournisseur cloud et la pseudonymisation activee, l'analyse de coherence envoyait les donnees en clair (noms, dates de naissance, SIREN). Elle est desormais pseudonymisee comme le chat, les observations et les rapports ; les resultats sont affiches en clair.
- Pseudonymisation : le modele n'elide plus devant un jeton (« d'Perigord Tir et Chasse » une fois le nom remis en clair).
- Observations : plus de qualification des faits (infraction, contournement, intention de masquer) ; une propriete est lue selon son nom (un SIREN reste un SIREN).

## 1.3.2 — 2026-10-11

### Correctif

- Sur certains navigateurs, la lecture du texte d'un PDF (extraction) echouait avec « getOrInsertComputed is not a function ». OneNeurone utilise desormais la version compatible de pdf.js.

## 1.3.1 — 2026-10-10

### Correctif

- Avec OneNeurone installe, des boutons de ZeroNeurone disparaissaient (en haut du dossier : theme, cote du panneau, etc.). Les classes de mise en forme embarquees par le plugin passaient avant celles de ZeroNeurone ; elles passent desormais apres (sous-couche `utilities.plugin`).

## 1.3.0 — 2026-10-10

### Extraction — sources au passage avec MarkNeurone (ZeroNeurone 2.64+)

- Avec MarkNeurone installe, un element, une relation ou un evenement accepte a pour source le passage du document ou il a ete lu, `[Piece 12 p.3](mn:1a2b3c4d)`, au lieu du document entier. MarkNeurone retrouve le passage (le nom, les mots d'un nom a l'autre, du nom a la date) et le surligne ; sinon la source reste au niveau du document.
- **Accepter auto** donne des passages a verifier dans MarkNeurone ; une entite acceptee une par une donne un passage valide.
- Le lecteur de MarkNeurone peut confier un document, ou la selection, a l'extraction : le panneau Cortex s'ouvre sur ce texte (service `oneneurone:extraction`).
- Sans MarkNeurone ou avec une version de ZeroNeurone anterieure, rien ne change.
- Nouvelle extraction (lecteur MarkNeurone ou menu contextuel) alors que des entites restent a traiter : confirmation avant de remplacer les resultats affiches. Auparavant, le menu contextuel changeait la source en laissant les anciens resultats.

### Correctif

- Une date sans heure renvoyee par le modele (`2026-03-03`) etait lue comme minuit UTC et affichee 01:00 ou 02:00 en France. Elle est maintenant enregistree a 00:00 locale, que ZeroNeurone lit comme la journee entiere, comme dans MarkNeurone.

### Documentation

- Extraction : section « Avec MarkNeurone ».

## 1.2.8 — 2026-10-07

### Extraction — une source par ligne

- Le champ source s'ecrit maintenant avec une piece par ligne, au lieu de pieces separees par ` ; ` sur une seule ligne.
- Lecture des deux formats : un champ deja ecrit avec ` ; ` est toujours reconnu, et passe au format une piece par ligne la prochaine fois qu'une piece y est ajoutee.
- Correctif : dans un champ source sur plusieurs lignes, une piece deja citee pouvait etre ajoutee en double.

## 1.2.7 — 2026-10-07

### Extraction — sources cliquables (ZeroNeurone 2.62+)

- Une piece qui est un fichier s'ecrit maintenant comme un lien dans le champ source : `[Piece 12](asset:3fa1c2d9)`. ZeroNeurone 2.62 l'affiche cliquable et ouvre l'apercu du document ; un document absent du dossier apparait grise.
- Les sources issues des notes d'un element restent au format `Notes [on:3fa1c2d9]` (pas de fichier a ouvrir), de meme que toutes les sources avec une version de ZeroNeurone anterieure (detection par `features.sourceLinks`).
- Migration : une source deja ecrite `nom [on:3fa1c2d9]` est reconnue comme la meme piece et passe au format lien la prochaine fois qu'elle est citee. Une source editee a la main autour du lien n'est ni modifiee ni dupliquee.
- Libelles echappes (`]`, `\`) selon le parseur de ZeroNeurone.

### Documentation

- Extraction : sources cliquables, cas des notes et des fichiers non conserves, migration.

## 1.2.6 — 2026-10-07

### Extraction — provenance des pieces

- Une fusion avec un element existant perdait la trace du second document : le champ source n'etait pas complete et le lien `extrait de` n'etait pas cree. Chaque piece est maintenant ajoutee au champ source de l'element (`Piece 12 [on:3fa1c2d9] ; Piece 14 [on:8be07a11]`), separee par ` ; ` comme dans la fusion de ZeroNeurone. Le code identifie le document par le SHA-256 de son contenu : il est le meme pour un fichier depose ou joint au dossier, et survit a l'export/import.
- Relations et evenements deja presents ne sont plus recrees : la nouvelle piece est ajoutee a leur source.
- Plusieurs documents extraits ensemble : chaque entite, relation ou evenement n'est rattache qu'aux documents dont le texte le cite.
- Reference de piece (`piece 12`, `scelle 3`...) saisie dans la liste des sources, conservee par dossier (table `documentRefs`, chiffree) et ecrite a la place du nom du fichier. Les sources ecrites auparavant sous le nom du fichier sont mises a jour a la prochaine extraction du document.
- « Media en source » est coche par defaut.

### Extraction — fusion

- Propriete deja presente avec une autre valeur : choix entre **Garder l'existante**, **Remplacer** et **Conserver les deux** (deux proprietes de meme nom, comme la fusion de ZeroNeurone), au lieu d'un ecrasement (11 langues).
- Correction : l'ajout d'evenements a un element remplacait ses evenements existants.

### Canvas

- Les elements crees par le Neurone sont dimensionnes pour afficher leur label en entier lorsque la taille automatique de ZeroNeurone le tronquerait (forme du TagSet prise en compte, elements redimensionnes a la main inchanges).
- Les actions du menu contextuel ouvrent l'onglet Cortex du panneau lateral.

### Documentation

- Extraction : provenance des pieces, reference, fusion des proprietes ; tags du Tag Manager et onglet Tags (1.2.5).
- Theme hugo-book epingle en v0.14.0 (la v0.15.0 supprime le SASS utilise par la doc).

## 1.2.5 — 2026-10-03

### Extraction — tags du Tag Manager

- Les elements extraits recevaient des tags en doublon de ceux du Tag Manager (`personne` au lieu de `Personne`, `vehicule` au lieu de `Véhicule`, `compte` au lieu de `Compte bancaire`) et perdaient l'icone, la forme et la couleur du TagSet. Le type extrait est maintenant rattache au tag existant (sans tenir compte de la casse ni des accents), et place en premier : ZeroNeurone n'applique le visuel que du premier tag. `source:neurone` passe en second.
- Nouvel onglet **Tags** dans les parametres : associe chaque type extrait (y compris les types metier comme `ioc`, `infraction` ou les termes GLiNER) a un tag existant, choisi dans la liste des TagSets et des tags du dossier, avec filtre et icones (11 langues).

### Developpement

- Le point d'entree de developpement attend l'initialisation asynchrone d'i18n de ZeroNeurone avant d'enregistrer les plugins (`addResourceBundle is not a function`).

## 1.2.4 — 2026-10-01

### Menu contextuel

- « Demander au Neurone » et « Expliquer les connexions » transmettaient l'identifiant complet de l'element, alors que le contexte du graphe n'en expose que les 6 derniers caracteres : le modele repondait que l'element n'apparaissait pas dans les donnees. Le prompt cite desormais le libelle et l'identifiant court, au format du contexte. En mode compact, le libelle permet aussi au filtrage par mots-cles de retenir l'element et ses voisins.
- « Demander au Neurone » devient « Discuter de la selection » (11 langues).

### Endpoints personnalises

- Le chemin de l'URL saisie etait ignore : `https://hote/api/v1` listait les modeles sur `https://hote/v1/models`. Les URLs de chat et de liste des modeles sont maintenant derivees du chemin saisi (URL `/chat/completions` complete ou base d'API). Ollama conserve aussi le prefixe d'un reverse proxy pour `/api/tags`.

## 1.2.3 — 2026-08-24

### Extraction — documents volumineux

- Un document partait en une seule requete quelle que soit sa taille : au-dela d'un certain volume la reponse du modele etait coupee par la limite de tokens et seule une reparation partielle du JSON sauvait le resultat. Le texte est desormais decoupe en morceaux d'environ 14 000 caracteres, aux frontieres de sources puis de paragraphes, avec un recouvrement pour ne pas trancher une entite en deux.
- Les morceaux partent en parallele sur les fournisseurs cloud, sequentiellement en local. Le bouton indique le morceau en cours.
- Les resultats sont fusionnes : entites rapprochees par nom (confiance la plus haute, proprietes cumulees), relations et evenements dedupliques. En dessous du seuil de decoupage, le comportement est inchange.
- Un PDF de plus de 10 pages etait tronque silencieusement : l'avertissement est desormais affiche, avec le nombre de pages lues.

### Extraction — rapprochement avec le graphe

- La liste des elements deja presents dans le graphe n'etait transmise au modele que pour le prompt generique. Des que la classification reussissait — donc dans le cas courant — les sept prompts specialises partaient sans elle, et le rapprochement suggere par le modele (`suggested_match`) ne pouvait jamais se produire. La section de correspondance est maintenant commune a tous les types de documents.
- Detection de doublons : les libelles du graphe sont normalises une seule fois au lieu d'une fois par entite extraite, et les trois passes successives (exact, suggestion du modele, similarite) sont fusionnees en une.

### Cout et fiabilite des appels

- Le prompt de NER (7 a 12 Ko) et celui de classification sont desormais marques pour la mise en cache cote fournisseur, la liste des elements du graphe restant dans un bloc separe non cache. Le prefixe reste ainsi stable d'une extraction a l'autre et d'un morceau au suivant.
- Ollama : la taille de fenetre de contexte (`num_ctx`) etait calculee sur le budget de sortie seul, sans rapport avec la taille reelle du prompt. Comme Ollama tronque par la gauche, c'est le prompt systeme qui disparaissait en premier sur les gros documents. Elle est maintenant dimensionnee sur l'entree reelle, sans jamais descendre sous la valeur precedente.
- Une erreur sur un morceau interrompt desormais la file d'attente au lieu de laisser partir les requetes suivantes.
- Une annulation pendant la classification n'est plus confondue avec un echec de classification (qui faisait retomber silencieusement sur le prompt generique).

### Analyse

- Coherence et impulsions LLM, qui ne dependent pas l'une de l'autre, sont lancees en parallele au lieu de s'enchainer.
- Reparation du JSON tronque etendue a la classification de document et aux impulsions d'analyse — elle n'existait que pour l'extraction.
- Le contexte du graphe est memoise et recalcule uniquement quand les donnees changent, au lieu d'etre reserialise a chaque tour de dialogue et a chaque rendu de modale.
- Nettoyage des commentaires dans les reponses JSON : une URL contenant `//` voyait sa fin supprimee.

### Analyse croisee

- Le mode compact ne se declenchait jamais : la decision etait prise avant l'ajout de la moindre entite. Le contexte est desormais rendu en entier puis re-rendu en compact s'il depasse le budget.
- Troncature alignee sur l'estimation de tokens reellement utilisee (elle depassait le budget annonce d'environ 14 %).
- Comparaison des libelles entre enquetes : les paires dont les longueurs excluent deja tout rapprochement sont ecartees avant le calcul de distance.

## 1.2.2 — 2026-08-20

### Pseudonymisation — extraction depuis un document non importe

- La carte de pseudonymisation ne couvrait que les entites deja presentes dans le graphe : un PDF fraichement depose atteignait le LLM cloud sans redaction, y compris pour la passe de classification.
- La carte est desormais etendue avec le contenu du document lui-meme (regex email/telephone/IBAN + GLiNER local) avant tout envoi, et reutilisee a l'identique pour l'apercu de confidentialite et pour l'envoi reel.
- Les indices GLiNER inseres dans le prompt de NER sont desormais eux aussi passes par la sanitisation (ils pouvaient reintroduire des noms deja masques).
- Regex telephone corrigee : les mobiles francais a 5 groupes (06 XX XX XX XX) etaient tronques a 4, laissant les deux derniers chiffres en clair.
- La passe GLiNER de sanitisation utilise desormais un jeu de labels dedie (adresse, telephone, IBAN...) et un seuil de confiance abaisse, au lieu des labels generiques du type de document.
- Avertissement affiche quand GLiNER est desactive : le masquage des noms d'un document neuf en depend.

### Extraction — montants et proprietes de relation

- Le prompt PV judiciaire ne demandait jamais les montants (prix, versement, prejudice) — ajoute en propriete d'entite et dans la description des evenements.
- `ExtractedRelationship` supporte desormais des proprietes : cinq prompts (rapport d'enquete, corporate, sinistre, presse, generique) demandaient deja un `Montant`/`Devise` sur les relations financieres, mais le parseur les ignorait silencieusement.

### Extraction — ergonomie et tracabilite

- Le bouton "Extraire" ne se desactivait plus pendant la preparation de la sanitisation (passe GLiNER) ; il indique maintenant la phase en cours (analyse locale puis extraction LLM).
- Acceptation d'une entite extraite : choix cumulables entre creer un lien graphe vers le media source et/ou inscrire son libelle dans le champ source de l'entite.

## 1.2.1 — 2026-07-05

### Pseudonymisation renforcee

- **Alias de noms de personnes** : chaque token distinctif d'un nom de personne ou d'analyste ("Lemaire", "M. LEMAIRE", "Marc" seul dans une note) est remplace par le meme pseudonyme que le nom complet.
- **Frontieres de mots** : le remplacement respecte les frontieres de mots Unicode — un "Marc" mappe ne corrompt plus "Marche" ni "Marcus".
- **Insensibilite aux accents** : "Geneve" ecrit sans accent matche la cle "Genève", et inversement.
- **Scan inline etendu** : les telephones, emails et IBAN embarques dans les valeurs de proprietes, labels de liens et labels d'evenements sont desormais detectes (seules les notes et descriptions l'etaient).
- **Detection multilingue des cles de proprietes** : les cles sensibles sont reconnues dans les 11 langues du plugin (telefono, handy, komórka, телефон, indirizzo, dowód, geburtsdatum...), avec matching en debut de token pour eviter les faux positifs ("hotel" ne declenche pas "tel").
- **Dates de naissance** : les cles de type "ne le" / birth / geburtsdatum sont pseudonymisees.
- Le nom du dossier beneficie des alias de forme courte comme les organisations.
- Valide par un banc de 14 cas : fuites, faux positifs, accents, aller-retour, mode expurgation.

## 1.2.0 — 2026-07-05

### Prompts personnalises

- **Modeles de rapport personnalises** : l'analyste peut creer ses propres modeles de rapport (nom + prompt libre), listes dans le menu de generation sous les 5 registres natifs. CRUD complet, persistance locale (Dexie v8), import/export JSON pour partage entre postes. Les modeles partent d'un squelette neutre — les prompts natifs restent chiffres et ne sont jamais exposes.
- **Consignes libres par rapport** : champ optionnel a chaque generation (destinataire, angle, longueur, points a developper), ajoute au prompt sans affaiblir les regles de factualite.
- **Instructions persistantes du dialogue** : instructions par dossier (bouton reglages dans la toolbar du chat), appliquees a chaque question.

### Optimisation du contexte (tokens)

- Le contexte graphe est place dans un **bloc systeme dedie et cacheable**, avant les instructions de tache : prompt caching Anthropic (lectures en cache a 10% du prix sur dialogue multi-tour, regeneration de section, verification) et reutilisation du KV-cache local (Ollama, LM Studio, WebLLM) entre taches.
- **Profils de contexte par tache** : rapport (sans index des entites), analyse (notes 150, sans extraits de documents), dialogue (inchange).
- **Liens** : detail complet cote source uniquement (au lieu d'une duplication → et ←), notes de lien nettoyees et tronquees a 200 caracteres.
- **Groupes homogenes en tables** : les entites de meme type et memes proprietes (>= 8, typique des imports forensiques) sont serialisees en table markdown — cles ecrites une fois par groupe.
- Estimation de tokens calibree pour le francais (3.5 chars/token au lieu de 4).
- Historique de dialogue plafonne aux 12 derniers messages envoyes au LLM (l'UI affiche tout).

### Corrections

- **Double enregistrement du plugin en dev workspace** : le manifest de plugins est filtre par le serveur de dev (le oneneurone.js compile n'est plus charge en plus du plugin workspace) et `registerSlots()` retire ses extensions precedentes avant de re-enregistrer.

## 1.1.22 — 2026-07

- Provider Mistral AI + OCR d'images.

## 1.1.20 — 2026-06

- Fallback OCR vision pour les PDF scannes attaches au graphe.

## 1.1.19 — 2026-06

- Plafonds du context builder (echantillonnage evenements, textes extraits).
- Liste de modeles Anthropic dynamique.
- Fusion differentielle + rapprochement d'entites assiste par LLM.

## 1.1.17 — 2026-05

- Durcissement securite : air-gap, detection PII inline, validation de schema LLM, decompression DOCX securisee.
