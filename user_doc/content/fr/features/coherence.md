---
title: "Coherence"
weight: 6
---

# Analyse de coherence

L'analyse de coherence verifie systematiquement la qualite et la consistance de votre graphe d'investigation. Elle detecte les incoherences temporelles, structurelles, les doublons et les contradictions factuelles.

## Categories d'anomalies

### Temporelles

| Anomalie | Description |
|---|---|
| **Date future** | Un element a une date dans le futur |
| **Plage inversee** | La date de fin est anterieure a la date de debut |
| **Evenement hors plage** | Un evenement est date avant ou apres la periode d'existence de l'element |
| **Lien hors plage** | Un lien est date en dehors de la periode d'existence d'un des elements relies |

### Structurelles (graphe)

| Anomalie | Description |
|---|---|
| **Hub** | Un element a un nombre de connexions anormalement eleve |
| **Noeud isole** | Un element n'a aucune connexion |
| **Lien orphelin** | Un lien reference des elements inexistants |

### Doublons

| Anomalie | Description |
|---|---|
| **Doublon probable** | Deux elements ont des noms tres similaires (algorithmique) |
| **Doublon confirme** | Le LLM confirme que deux elements representent la meme entite |

### Factuelles (LLM)

| Anomalie | Description |
|---|---|
| **Contradiction** | Deux informations dans le graphe se contredisent |
| **Synthese** | Observation globale sur la coherence de l'enquete |

## Lancer une analyse de coherence

L'analyse de coherence est integree aux boutons d'analyse dans l'onglet **Impulsions** :

- **Rapide** : analyse algorithmique (temporelle + structurelle + doublons)
- **Avancee** : analyse complete avec LLM (+ factuelles + confirmation doublons + synthese)

Les anomalies detectees s'affichent dans la section **Coherence** sous les impulsions.

## Niveaux de severite

| Severite | Signification |
|---|---|
| **Haute** | Incoherence avere qui necessite correction |
| **Moyenne** | Anomalie probable a verifier |
| **Basse** | Observation qui merite attention |

## Gestion des anomalies

Chaque anomalie peut etre **ecartee** individuellement. Les anomalies ecartees sont masquees mais restent accessibles.

{{< hint info >}}
Le dernier rapport de coherence est conserve par investigation. Une nouvelle analyse remplace le rapport precedent.
{{< /hint >}}
