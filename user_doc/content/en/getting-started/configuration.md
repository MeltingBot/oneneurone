---
title: "Synapse Configuration"
weight: 2
---

# Synapse Configuration

The **Synapse** is the connection between OneNeurone and a language model (LLM). It is the brain of the Neurone.

## Accessing the configuration

1. Click the **Neurone** button in the header
2. If no Synapse is configured, the configuration modal opens automatically
3. Otherwise, click the gear icon next to the connection status

## Available providers

### Ollama (local --- recommended)

The simplest and most confidential mode. No data leaves your machine.

1. Install [Ollama](https://ollama.ai)
2. Download a model: `ollama pull mistral` (or `llama3.1`, `qwen2.5`, etc.)
3. In OneNeurone:
   - **Provider**: Ollama (local)
   - **Endpoint**: `http://localhost:11434` (default)
   - **Model**: click **Search** to list installed models
4. Click **Test connection** then **Save**

**Recommended models:**

| Model | Size | Use case |
|---|---|---|
| `mistral` (7B) | 4 GB | Dialogue, basic NER |
| `llama3.1` (8B) | 5 GB | Good quality/speed balance |
| `qwen2.5` (7B) | 4 GB | Good in French |
| `mistral-nemo` (12B) | 7 GB | Better quality, slower |

### LM Studio (local)

Same as Ollama but with a graphical interface for managing models.

- **Endpoint**: `http://localhost:1234` (default)
- Make sure the local server is started in LM Studio

### Browser (offline)

The model runs directly in your browser via WebGPU. Zero installation, zero server.

- Requires a WebGPU-compatible browser (Chrome 113+, Edge 113+)
- First load downloads the model weights (~2 GB, cached afterward)
- Performance limited by your machine's GPU
- Ideal when no installation is possible

### Anthropic (cloud)

Access to Claude models (Sonnet, Opus).

- **API key**: get one at [console.anthropic.com](https://console.anthropic.com)
- **Model**: `claude-sonnet-4-5-20250929` recommended
- Data is sent to Anthropic servers (see [Privacy]({{< relref "privacy" >}}))

### OpenAI (cloud)

Access to GPT-4 and reasoning models.

- **API key**: get one at [platform.openai.com](https://platform.openai.com)
- **Model**: `gpt-4o` recommended, `o3` for advanced reasoning
- Data is sent to OpenAI servers (see [Privacy]({{< relref "privacy" >}}))

### Custom

Any endpoint compatible with the OpenAI API (`/v1/chat/completions`).

- Useful for internal deployments, enterprise proxies, or other providers (Mistral API, Groq, Together, etc.)

## Advanced options

### Context format

| Format | Use case |
|---|---|
| **Text** | Small local models (< 8B). Compact, readable context |
| **JSON** | Advanced models (GPT-4, Claude). Structured, exhaustive context |
| **Compact** | Browser models. Ultra-compact for reduced context window |

The format is auto-detected based on the provider, but you can override it manually.

### Response length

- **Short**: concise responses, ideal for simple questions
- **Medium**: default balance
- **Long**: detailed responses, ideal for reports and analyses

### Pseudonymization (cloud providers only)

{{< hint warning >}}
When enabled, names and personal information are replaced by typed pseudonyms (PERSON_01, ORGANIZATION_02, etc.) before sending to the LLM. Responses are de-anonymized locally. See [Privacy]({{< relref "privacy" >}}) for details.
{{< /hint >}}

### Preview before sending (cloud providers only)

When enabled, a modal displays exactly what data will be sent to the LLM, with the estimated token count and destination. You confirm or cancel before each request.

## Tag mapping (Tags tab)

The **Tags** tab in the settings maps each extracted entity type to an existing ZeroNeurone tag. The created element then inherits that tag's icon, shape and color (see [Extraction]({{< relref "extraction" >}})).

- Each row is a type returned by the extraction (`personne`, `entreprise`, `compte`, `ioc`, `infraction`...). The selector shows the tag that will be used.
- **By default**, the tag with the same name is used if it exists in the Tag Manager (case and accents ignored). A type with no match is shown greyed out: it will be created as a new tag, without visual.
- Click the selector to pick another tag. The list only offers existing tags: first the **Tag Manager** ones (with their icon), then, after a separator, those used in the open investigation. The **Filter** field helps find a tag in a long list.
- Picking the default tag again cancels the mapping.
- **Add a type**: enter a term missing from the list (e.g. a domain-specific type or a GLiNER label such as `shell company`), choose the target tag, then click **+**. Added types can be removed with the cross.

{{< hint info >}}
Mappings apply immediately, without **Save**, and are stored in the browser. They apply to every investigation and are cleared by **Erase all plugin data** (Privacy tab).
{{< /hint >}}

## Per-investigation configuration

Each investigation can have its own Synapse (e.g., Ollama for confidential cases, Claude for complex analyses). The per-investigation configuration takes priority over the global configuration.
