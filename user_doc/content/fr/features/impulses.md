---
title: "Impulsions & Analyse"
weight: 4
---

# Impulsions & Analyse

Les **impulsions** sont des observations generees par le Neurone sur votre graphe. Elles signalent des patterns, des lacunes et des anomalies que vous n'auriez peut-etre pas remarques.

## Types d'impulsions

| Type | Icone | Description |
|---|---|---|
| **Pattern** | Motif | Structure recurrente ou significative dans le graphe |
| **Lacune** | Vide | Information manquante ou zone non documentee |
| **Anomalie** | Alerte | Incoherence ou element suspect |
| **Temporel** | Horloge | Observation liee a la timeline |
| **Suggestion** | Ampoule | Piste d'investigation a explorer |

## Sources d'impulsions

### Algorithmique (sans LLM)

Detectees instantanement par analyse du graphe :

- **Noeuds isoles** : elements sans aucune connexion
- **Noms similaires** : paires d'elements avec des labels proches (doublon potentiel)
- **Points de passage** : elements qui connectent des clusters distincts (ponts)
- **Grands clusters** : groupes d'entites fortement connectees
- **Elements sans date** : elements qui enrichiraient l'analyse temporelle s'ils etaient dates

### IA (avec LLM)

Detectees par envoi du contexte du graphe au LLM :

- Patterns complexes non detectables algorithmiquement
- Hypotheses a verifier
- Connexions manquantes probables
- Observations semantiques sur les donnees

## Lancer une analyse

Dans l'onglet **Impulsions** du Cortex :

- **Rapide** : analyse algorithmique uniquement (impulsions + coherence, sans LLM) --- instantanee
- **Avancee** : analyse complete avec LLM --- plus longue mais plus riche

## Gestion des impulsions

Chaque carte d'impulsion propose :

- **Interroger** : ouvre le dialogue avec le contexte de l'impulsion pre-charge
- **Marquer comme lu** : masque l'impulsion (recuperable via "Afficher lues")

Les impulsions sont persistees localement (base Dexie) par investigation.

## Bonnes pratiques

{{< hint info >}}
- Lancez une analyse **Rapide** regulierement pendant votre investigation
- Lancez une analyse **Avancee** avant la redaction d'un rapport
- Utilisez **Interroger** pour approfondir une impulsion dans le dialogue
- Les impulsions ne sont pas des conclusions --- ce sont des pistes a verifier
{{< /hint >}}
