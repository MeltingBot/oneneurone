---
title: "Cross-Analysis"
weight: 5
---

# Cross-Analysis

Cross-analysis compares multiple investigations to detect shared entities, recurring patterns and correlations between cases.

## Principle

When working on multiple investigations, actors, methods or structures may overlap. Cross-analysis automates this detection.

## Running a cross-analysis

1. From the ZeroNeurone **home page**, click the **Cross-analysis** button
2. Select **2 or more investigations** from the list
3. Click **Analyze**

The analysis proceeds in three phases:

| Phase | Description | Duration |
|---|---|---|
| **Data** | Loading graphs from selected investigations | Instant |
| **Algorithmic** | Detection of similar labels, shared properties, common tags, temporal proximity | A few seconds |
| **AI** | LLM analysis of complex patterns (modus operandi, structural parallels, temporal correlations) | Variable |

## Types of matches

### Shared entities

| Type | Description |
|---|---|
| **Similar label** | Two elements in different investigations have close names (similarity >= 70%) |
| **Shared property** | Same property value (e.g., same phone number in two cases) |
| **Common tag** | Same tags between elements from different cases |

### Patterns (AI)

| Type | Description |
|---|---|
| **Modus operandi** | Similar methods identified across investigations |
| **Structural parallel** | Analogous graph structures |
| **Temporal correlation** | Synchronized events across cases |
| **Common target** | Same target or victim in multiple investigations |
| **Shared network** | Actors belonging to the same network in different investigations |

## Results

Results are displayed in two tabs:

- **Shared entities**: list of entity matches with similarity score
- **Patterns**: LLM-detected patterns with description and involved investigations

Each result can be:

- **Copied** to clipboard (per tab)
- **Dismissed** individually

## History

Previous analyses are preserved and accessible via the **Previous analyses** button. You can review past analysis results without rerunning them.
