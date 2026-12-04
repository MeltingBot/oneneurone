---
title: "Contextual Dialogue"
weight: 1
---

# Contextual Dialogue

The Neurone answers your questions based exclusively on the data in your investigation graph. It is the graph that speaks.

## Usage

1. Switch to **Mode One**
2. Open the Cortex panel (`Ctrl+Shift+N` or click the Neurone button)
3. The **Dialogue** tab is active by default
4. Type your question and press Enter

## Example questions

- *"What are the links between Fontaine and the subsidy?"*
- *"Summarize what we know about Holding LGF."*
- *"Who appears in at least 3 financial flows?"*
- *"Which elements have no source?"*
- *"If Fontaine is the principal, what should we expect to find?"*

## Graph context

The Neurone receives as context:

- The **elements** (persons, organizations, places, etc.) with their properties, tags, dates and notes
- The **links** between elements with their label, direction and properties
- The **analyst comments**
- The **graph metrics** (centrality, clusters, bridges, isolated nodes)
- The **event timeline**

### Context scope

- **Local models** (Ollama, LM Studio, Browser): the context is **targeted** --- only elements relevant to your question are sent (keyword matching + 1-hop neighbors)
- **Cloud models** (Anthropic, OpenAI): the context is **complete** in structured JSON --- the model receives the entire graph

## Multiple conversations

You can manage multiple conversations per investigation:

- Click **+** to create a new conversation
- Use the dropdown to switch between conversations
- Each conversation keeps its full history

Conversations are stored locally (Dexie database) and are never synchronized.

## Dossier instructions

You can define **persistent instructions** specific to each dossier: response style, analysis priorities, language, level of detail.

1. Click the **settings** icon (sliders) in the dialogue toolbar
2. Write your instructions --- *example: "Answer concisely, focus on the financial aspects."*
3. Save

The instructions are applied to every question in this dossier, including in hypothesis mode. The icon is highlighted when instructions are active. They are stored locally and never synchronized.

Like report instructions, they cannot weaken the factuality rules.

## Links to the graph

When the **Entity links** option is enabled (chain icon in the header), element names mentioned in the Neurone's responses become clickable. A click centers the canvas on the element and selects it.

## Hypothesis mode

By default, the Neurone strictly adheres to graph data. **Hypothesis mode** allows it to propose plausible speculations beyond the facts, clearly identified as such.

### Activation

Click the **lightbulb** icon in the dialogue toolbar (next to the entity links icon). The icon becomes colored when the mode is active.

### Behavior

In hypothesis mode, the Neurone:

- Clearly distinguishes **facts** from **hypotheses**
- Prefixes each hypothesis with a confidence level (high, medium, low)
- Cites graph data supporting the hypothesis
- Flags elements that could contradict the hypothesis
- Suggests **investigation leads** to verify or disprove

### Example questions

- *"If Fontaine is the principal, what would be consistent?"*
- *"What hypothesis could explain the absence of a link between X and Y?"*
- *"What scenarios are compatible with the timeline?"*

{{< hint info >}}
Hypothesis mode is persisted --- it remains active across sessions until you disable it.
{{< /hint >}}

## Context menu

In Mode One, the context menu on a graph element offers:

- **Ask the Neurone**: opens the Cortex with the element pre-scoped
- **Summarize notes**: requests a summary of the element's notes
- **Explain connections**: requests an analysis of the element's links

## Streaming

Responses arrive in real-time (SSE streaming). You can:

- Watch the response build progressively
- Click **Stop** to interrupt a response in progress

## Recommended models for dialogue

| Model | Quality | Speed |
|---|---|---|
| Claude Sonnet 4.5 | Excellent | Fast |
| GPT-4o | Excellent | Fast |
| Mistral Nemo 12B | Good | Medium |
| Llama 3.1 8B | Fair | Fast |
| Mistral 7B | Fair | Very fast |

{{< hint warning >}}
Models with less than 3B parameters are not recommended for investigation dialogue --- they may fabricate information.
{{< /hint >}}
