---
title: "Documentation OneNeurone"
type: docs
---

# OneNeurone

**Le Neurone propose, l'analyste dispose.**

OneNeurone est un plugin IA pour [ZeroNeurone](https://zeroneurone.com). Il assiste l'analyste dans ses investigations sans jamais modifier le graphe directement.

## Philosophie

- **Le Neurone propose, l'analyste dispose** --- aucune action automatique, tout est declenche par l'utilisateur
- **Le Neurone ne modifie jamais le graphe directement** --- il ecrit dans les stores ZeroNeurone uniquement apres validation explicite
- **Local-first** --- le mode recommande est 100% hors-ligne via Ollama ; les providers cloud sont optionnels

## Fonctionnalites

| Fonctionnalite | Description |
|---|---|
| [Discussion contextuelle]({{< relref "features/dialogue" >}}) | Posez des questions en langage naturel sur votre graphe d'investigation |
| [Extraction d'entites]({{< relref "features/extraction" >}}) | Extraction NER depuis documents PDF, TXT, MD ou notes |
| [Generation de rapports]({{< relref "features/reports" >}}) | Brouillons complets adaptes a 5 registres metier |
| [Impulsions & Analyse]({{< relref "features/impulses" >}}) | Detection de patterns, lacunes et anomalies |
| [Analyse croisee]({{< relref "features/cross-analysis" >}}) | Recoupement inter-enquetes |
| [Coherence]({{< relref "features/coherence" >}}) | Verification temporelle, structurelle et factuelle |

## Providers supportes

| Provider | Type | Avantage |
|---|---|---|
| **Ollama** | Local | 100% hors-ligne, aucune donnee transmise |
| **LM Studio** | Local | Interface graphique, large catalogue de modeles |
| **Navigateur** | Local | Zero installation, WebGPU, hors-ligne total |
| **Anthropic** | Cloud | Claude --- qualite maximale, raisonnement avance |
| **OpenAI** | Cloud | GPT-4, modeles de raisonnement (o1, o3) |
| **Custom** | Cloud/Local | Tout endpoint compatible OpenAI |

## Demarrage rapide

1. [Installez OneNeurone]({{< relref "getting-started/installation" >}})
2. [Configurez votre Synapse (LLM)]({{< relref "getting-started/configuration" >}})
3. Basculez en **Mode One** et posez votre premiere question
