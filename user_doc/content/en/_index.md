---
title: "OneNeurone Documentation"
type: docs
---

# OneNeurone

**The Neurone proposes, the analyst decides.**

OneNeurone is an AI plugin for [ZeroNeurone](https://zeroneurone.com). It assists analysts in their investigations without ever modifying the graph directly.

## Philosophy

- **The Neurone proposes, the analyst decides** --- no automatic action, everything is triggered by the user
- **The Neurone never modifies the graph directly** --- it writes to ZeroNeurone stores only after explicit validation
- **Local-first** --- the recommended mode is 100% offline via Ollama; cloud providers are optional

## Features

| Feature | Description |
|---|---|
| [Contextual dialogue]({{< relref "features/dialogue" >}}) | Ask natural language questions about your investigation graph |
| [Entity extraction]({{< relref "features/extraction" >}}) | NER extraction from PDF, TXT, MD documents or notes |
| [Report generation]({{< relref "features/reports" >}}) | Complete drafts adapted to 5 professional registers |
| [Impulses & Analysis]({{< relref "features/impulses" >}}) | Pattern, gap and anomaly detection |
| [Cross-analysis]({{< relref "features/cross-analysis" >}}) | Cross-investigation matching |
| [Coherence]({{< relref "features/coherence" >}}) | Temporal, structural and factual verification |

## Supported providers

| Provider | Type | Advantage |
|---|---|---|
| **Ollama** | Local | 100% offline, no data transmitted |
| **LM Studio** | Local | Graphical interface, large model catalog |
| **Browser** | Local | Zero installation, WebGPU, fully offline |
| **Anthropic** | Cloud | Claude --- maximum quality, advanced reasoning |
| **OpenAI** | Cloud | GPT-4, reasoning models (o1, o3) |
| **Custom** | Cloud/Local | Any OpenAI-compatible endpoint |

## Quick start

1. [Install OneNeurone]({{< relref "getting-started/installation" >}})
2. [Configure your Synapse (LLM)]({{< relref "getting-started/configuration" >}})
3. Switch to **Mode One** and ask your first question
