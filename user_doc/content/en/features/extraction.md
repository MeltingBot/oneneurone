---
title: "Entity Extraction"
weight: 2
---

# Entity Extraction (NER)

The Neurone automatically extracts entities (persons, organizations, places, etc.) and their relationships from your documents. The analyst validates each extraction before insertion into the graph.

## Principle

1. **You select** elements in the graph (those containing text: notes, attached files)
2. **The Neurone extracts** entities, relationships and events via NER (Named Entity Recognition)
3. **You validate** each entity: accept, reject or merge with an existing element
4. **Validated entities** are inserted into the graph with their type tag (e.g. `Personne`) and the `source:neurone` tag

## Launching an extraction

### From the context menu

1. Select one or more elements in the graph
2. Right-click > **Extract entities**
3. The Extraction panel opens in the Cortex

### From a file

1. In the Extraction tab, drop a file (PDF, TXT or MD) into the drop zone
2. The Neurone analyzes the document and automatically classifies its type
3. Extraction starts on the file content

### Scanned PDFs (OCR)

{{< hint info >}}
If a PDF has no text layer (scanned document), the Neurone detects it and offers **LLM-based OCR** (requires a vision model such as GPT-4o or Claude).
{{< /hint >}}

## Detected entity types

| Type | Examples |
|---|---|
| Person | Names, surnames, aliases |
| Organization | Companies, associations, administrations |
| Place | Cities, addresses, countries |
| Vehicle | License plates |
| Document | Passport numbers, ID cards |
| Account | IBAN, account numbers |
| Phone | Phone numbers, fax |
| Email | Email addresses |
| Event | Dates, meetings, transactions |

## Applied tags

Every element created by an extraction receives two tags:

1. **Its type tag**, matched against ZeroNeurone's **Tag Manager** tags: the type `personne` becomes `Personne`, `vehicule` becomes `Véhicule`, `compte` becomes `Compte bancaire`. Matching ignores case and accents. If no existing tag matches, the type is kept as is (e.g. `infraction`).
2. **`source:neurone`**, to identify elements produced by the Neurone.

The type tag comes first: it gives the element the **icon, shape and color** defined in the Tag Manager.

{{< hint info >}}
To choose the tag used for a type yourself (e.g. `personne` -> `Suspect`, `ioc` -> `IoC`), use the **Tags** tab in the Neurone settings. See [Configuration]({{< relref "configuration" >}}).
{{< /hint >}}

## Document provenance

Two options, below the list of extracted entities, keep track of the source document. Both are checked by default and can be combined:

- **Link to media**: creates an `extrait de` relationship from the media element to the entity.
- **Media as source**: writes the document in the element's **Source** field, as a link: `[Exhibit 12](asset:3fa1c2d9)`. In the detail panel, **Exhibit 12** is clickable and opens the document preview.

The link is clickable when the document is part of the investigation (file attached to an element, or **Keep source files** checked when dropping it). Otherwise the label is shown greyed out. Sources coming from an element's notes are written `Notes [on:3fa1c2d9]`, without a link. With a ZeroNeurone version older than 2.62, every source is written that way; it switches to the link form the next time the document is cited.

The code (after `asset:` or in brackets) identifies the document by its content: the same file keeps the same code whether it was dropped in the panel or attached to the investigation, and after an export/import. When an entity is found again in another document (merge), the new document is appended on a new line (fields written earlier with ` ; ` are still recognized). The Source field thus lists every document that mentions the element. Relationships and events follow the same rule: one already present is not created again, the new document is added to its source.

When several documents are extracted together, each entity is only attributed to the documents whose text mentions it.

### Document reference

Expand the source list (top of the panel) to give each document a **reference**: `exhibit 12`, `seal 3`, `bank statement March 2026`... It replaces the file name in the Source field. The reference is kept with the investigation: it is reused for every new extraction of the same document, and updates the sources previously written under the file name.

## Validation panel

For each extracted entity, the panel displays:

- **Name** and **type** of the entity
- **Confidence score** (0-100%)
- **Context**: the text excerpt where the entity was found
- **Properties** detected (address, phone, etc.)
- **Similar to**: if an existing element in the graph has a close name
- **LLM: Similar to**: if the LLM identified a semantic match with an existing element (nickname, alias, reversed order, etc.)

### Per-entity actions

- **Accept**: creates a new element in the graph. A long label is shown in full: the element is enlarged accordingly
- **Reject**: ignores the entity
- **Merge**: opens the merge dialog (always available, even when no duplicate is detected)

### Batch actions

- **Auto-accept >= 80%**: automatically accepts all entities with a confidence score >= 80% **and no detected duplicate**

## Detected relationships

The Neurone also detects relationships between entities:

- Direct relationships mentioned in the text (*"Dupont is the director of Acme Corp"*)
- Temporal relationships (*"March 15 meeting between A and B"*)
- Ownership relationships (*"Dupont's vehicle"*)

Duplicate relationships (same label, same elements at both ends) are detected automatically and not recreated, even with different accents (`"corps decouvert dans"` = `"corps découvert dans"`).

## Detected events

Temporal events are extracted with:

- Date (and end date if applicable)
- Descriptive label
- Associated entity
- Geolocation (if mentioned)

## Duplicate detection

The Neurone uses a multi-layered approach to detect matches with existing elements:

### 1. LLM matching (semantic)

During extraction, the Neurone provides the list of existing elements to the LLM. The LLM can then flag semantic matches that algorithms miss:

- **Nicknames and aliases**: "Ced'" -> "Cedric Dupont"
- **Reversed order**: "Duss Jean-Pierre" -> "Jean-Pierre Duss"
- **Transliterations**: "Vladimir" -> "Volodymyr"
- **Abbreviations**: "BNP" -> "BNP Paribas"
- **Surnames alone**: "Dupont" -> "Jean Dupont"

These matches are marked "LLM" in the panel.

### 2. Algorithmic matching

If the LLM doesn't flag anything, the Neurone applies a combined comparison:

- **Unicode normalization** (NFD + diacritic stripping): "Müller" = "Mueller"
- **Levenshtein distance**: for typos and short variations
- **Token similarity** (Jaccard): for word reorderings, name/surname inversions
- **Combined score >= 50%**: flags a potential duplicate, the analyst decides

### 3. Exact match

After normalization, if the label is strictly identical to an existing element, the match is automatic (100% score).

## Differential merge

The merge dialog works in two steps:

### Step 1: Choose the target

- **Suggestions**: pre-detected LLM and algorithmic matches, sorted by relevance
- **Free search**: a field to manually search for a graph element
- **Create new element**: if no match fits

### Step 2: Field-by-field merge

For each field of the extracted entity, you decide what gets merged into the existing element:

- **Label**: replace the existing label or keep it
- **Properties**: check the new properties to add. For a property already present with another value, choose **Keep existing**, **Replace** or **Keep both** (both values stay on the element, under the same name)
- **Tags**: add new tags (existing ones are kept). The type tag is suggested with the same rules as for a creation
- **Notes**: append the extraction context to existing notes
- **Date**: replace the existing date
- **Geolocation**: replace the existing geolocation

The source document is always added to the element's source, and the `extrait de` relationship is created if the option is checked (see [Document provenance](#document-provenance)).

No field is modified without your explicit validation. You can also confirm the merge without checking anything: the extracted entity will just be associated with the existing element (useful for creating relationships/events targeting this element).
