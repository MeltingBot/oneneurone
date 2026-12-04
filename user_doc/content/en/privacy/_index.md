---
title: "Privacy"
weight: 3
---

# Privacy

OneNeurone is designed with a **local-first** principle: your investigation data stays on your machine unless you explicitly choose otherwise.

## Where is the data?

| Data | Storage | Synchronized? |
|---|---|---|
| Investigation graph | IndexedDB (ZeroNeurone) | Yes, via Y.js if collaborative |
| Dialogue conversations | IndexedDB (OneNeurone) | No |
| Impulses | IndexedDB (OneNeurone) | No |
| Cross-analyses | IndexedDB (OneNeurone) | No |
| Synapse configuration | localStorage (AES-GCM encrypted) | No |
| API keys | localStorage (AES-GCM encrypted) | No |

## Local vs cloud providers

### Local providers (Ollama, LM Studio, Browser)

- The LLM runs on your machine or in your browser
- **No data leaves your workstation**
- No pseudonymization needed
- No preview before sending needed
- This is the recommended mode for sensitive investigations

### Cloud providers (Anthropic, OpenAI, Custom)

- Graph data is sent to an external server for processing
- Two protection mechanisms are available:

#### Pseudonymization

When enabled, before each cloud request:

1. Person names are replaced by `PERSON_01`, `PERSON_02`, etc.
2. Organization names by `ORGANIZATION_01`, etc.
3. Places by `PLACE_01`, etc.
4. Similarly for: vehicles, phones, emails, documents, bank accounts, addresses, IBANs, the analyst's name and the investigation name
5. The LLM responds using the pseudonyms
6. Pseudonyms are replaced locally with real names in the response

The pseudonymization map is never sent to the cloud. It remains entirely in local memory.

#### Preview before sending

When enabled, a modal displays:

- The exact data that will be sent (after pseudonymization if enabled)
- The estimated token count
- The destination (provider server)
- A **Confirm** or **Cancel** button

You maintain full control over each request.

#### Prompt caching (Anthropic)

To reduce costs, the graph context sent to Anthropic is marked as cacheable: Anthropic keeps it in an ephemeral server-side cache (about 5 minutes, renewed on each use) so the same data is not billed again on every dialogue turn. This cache does not change the nature of the data sent --- pseudonymization, when enabled, is applied beforehand.

## Secret encryption

API keys are encrypted with AES-GCM-256 in localStorage:

- The encryption key (CryptoKey) is stored in IndexedDB, non-extractable
- Encrypted values appear as `$SEALED$...` in localStorage
- This encryption protects against casual inspection (DevTools, basic XSS)
- It does not protect against an attacker with full browser access

## Data purge

**Settings > OneNeurone > Clear all data** removes:

- All conversations
- All impulses
- All cross-analyses
- The result cache
- Synapse configurations
- Encryption keys

Elements created via the Neurone and validated into the graph (tagged `source:neurone`) are **not** deleted --- they now belong to the investigation.

## Elements created by the Neurone

Every element inserted into the graph by the Neurone receives the `source:neurone` tag. This tag allows:

- Filtering AI-generated elements
- Auditing the Neurone's additions
- Distinguishing manually entered elements from those proposed by the Neurone
