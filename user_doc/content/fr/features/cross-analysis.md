---
title: "Analyse croisee"
weight: 5
---

# Analyse croisee

L'analyse croisee compare plusieurs investigations pour detecter des entites communes, des patterns recurrents et des correlations entre dossiers.

## Principe

Quand vous travaillez sur plusieurs enquetes, des acteurs, des methodes ou des structures peuvent se recouper. L'analyse croisee automatise cette detection.

## Lancer une analyse croisee

1. Depuis la **page d'accueil** de ZeroNeurone, cliquez le bouton **Analyse croisee**
2. Selectionnez **2 enquetes ou plus** dans la liste
3. Cliquez **Analyser**

L'analyse se deroule en trois phases :

| Phase | Description | Duree |
|---|---|---|
| **Donnees** | Chargement des graphes des enquetes selectionnees | Instantane |
| **Algorithmique** | Detection de labels similaires, proprietes communes, tags partages, proximite temporelle | Quelques secondes |
| **IA** | Analyse LLM des patterns complexes (modus operandi, paralleles structurels, correlations temporelles) | Variable |

## Types de correspondances

### Entites communes

| Type | Description |
|---|---|
| **Label similaire** | Deux elements dans des enquetes differentes ont des noms proches (similarite >= 70%) |
| **Propriete commune** | Meme valeur de propriete (ex: meme numero de telephone dans deux dossiers) |
| **Tag partage** | Memes tags entre elements de dossiers differents |

### Patterns (IA)

| Type | Description |
|---|---|
| **Mode operatoire** | Methodes similaires identifiees entre enquetes |
| **Parallele structurel** | Structures de graphe analogues |
| **Correlation temporelle** | Evenements synchronises entre dossiers |
| **Cible commune** | Meme cible ou victime dans plusieurs enquetes |
| **Reseau partage** | Acteurs appartenant au meme reseau dans differentes enquetes |

## Resultats

Les resultats s'affichent dans deux onglets :

- **Entites communes** : liste des correspondances d'entites avec score de similarite
- **Patterns** : patterns detectes par le LLM avec description et enquetes impliquees

Chaque resultat peut etre :

- **Copie** dans le presse-papier (par onglet)
- **Ecarte** individuellement

## Historique

Les analyses precedentes sont conservees et accessibles via le bouton **Analyses precedentes**. Vous pouvez consulter les resultats d'analyses passees sans les relancer.
