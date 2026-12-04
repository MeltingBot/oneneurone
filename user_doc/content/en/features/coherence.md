---
title: "Coherence"
weight: 6
---

# Coherence Analysis

Coherence analysis systematically verifies the quality and consistency of your investigation graph. It detects temporal inconsistencies, structural issues, duplicates and factual contradictions.

## Anomaly categories

### Temporal

| Anomaly | Description |
|---|---|
| **Future date** | An element has a date in the future |
| **Inverted range** | The end date is earlier than the start date |
| **Event out of range** | An event is dated before or after the element's existence period |
| **Link out of range** | A link is dated outside the existence period of one of its connected elements |

### Structural (graph)

| Anomaly | Description |
|---|---|
| **Hub** | An element has an abnormally high number of connections |
| **Isolated node** | An element has no connections |
| **Orphan link** | A link references non-existent elements |

### Duplicates

| Anomaly | Description |
|---|---|
| **Probable duplicate** | Two elements have very similar names (algorithmic) |
| **Confirmed duplicate** | The LLM confirms that two elements represent the same entity |

### Factual (LLM)

| Anomaly | Description |
|---|---|
| **Contradiction** | Two pieces of information in the graph contradict each other |
| **Summary** | Overall observation on the investigation's coherence |

## Running a coherence analysis

Coherence analysis is integrated into the analysis buttons in the **Impulses** tab:

- **Quick**: algorithmic analysis (temporal + structural + duplicates)
- **Advanced**: complete analysis with LLM (+ factual + duplicate confirmation + summary)

Detected anomalies are displayed in the **Coherence** section below the impulses.

## Severity levels

| Severity | Meaning |
|---|---|
| **High** | Proven inconsistency that requires correction |
| **Medium** | Probable anomaly to verify |
| **Low** | Observation that deserves attention |

## Managing anomalies

Each anomaly can be **dismissed** individually. Dismissed anomalies are hidden but remain accessible.

{{< hint info >}}
The latest coherence report is kept per investigation. A new analysis replaces the previous report.
{{< /hint >}}
