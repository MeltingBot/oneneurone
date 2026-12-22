---
title: "Report Generation"
weight: 3
---

# Report Generation

The Neurone generates complete report drafts from graph data, adapted to the professional register of your choice. The analyst shifts from writer to reviewer.

## Available registers

| Register | Typical audience | Style |
|---|---|---|
| **Judicial** | Magistrate, law enforcement | Formal, precise, legal references, conditional for hypotheses |
| **Intelligence** | Intelligence analysts, decision-makers | Synthetic, structured, confidence levels, recommendations |
| **Corporate** | Management, compliance | Professional, factual, business impact, action plan |
| **Journalistic** | Newsroom, public | Narrative, accessible, cited sources, chronological |
| **CERT / SOC** | Security team | Technical, IOC, timeline, remediation recommendations |

## Generating a report

1. Open the **report** in ZeroNeurone
2. In the toolbar, click **Generate with the Neurone**
3. Choose the register (or one of your custom templates)
4. Optionally add **instructions** for this generation
5. If you are using a cloud provider, the privacy preview is displayed
6. The report generates in streaming --- you see sections appear progressively
7. Click **Insert into report** to add the generated sections

## Generation instructions

Each generation offers an optional **Instructions** field to frame the report without creating a template: audience, angle, length, points to develop, elements to leave out.

> *Example: "Report for the prosecutor's office, focus on the financial aspects, 2 pages maximum."*

The dossier's last instructions are kept and filled in at the next generation, whatever the register. They go with the dossier's ZIP export and come back when it is imported. Clear the field to start without instructions.

Instructions steer the content and tone, but cannot weaken the factuality rules: the Neurone invents nothing and flags gaps.

## Custom templates

You can create your own report templates, in addition to the 5 native registers.

### Creating a template

1. Generation menu → **Manage templates**
2. Click **New template**
3. Give it a name and write the prompt: expected structure, tone, audience, sections
4. Save --- the template appears in the generation menu, below the native registers

The template prompt is free text. Graph data and factuality rules (nothing invented, gaps flagged, section format) are added automatically --- no need to describe them.

### Sharing templates

The template manager lets you **export** your templates as a JSON file and **import** them on another workstation. On import, a template with the same name is updated, otherwise it is created.

{{< hint info >}}
Custom templates are global (not tied to a dossier) and stored locally. They are never synchronized.
{{< /hint >}}

## Regenerating a section

Each report section has a **Regenerate this section** button that allows regenerating it independently without affecting the rest of the report.

## Report verification

The **Verify report** button launches a cross-check between the report content and the graph data. The Neurone detects:

| Severity | Issue type |
|---|---|
| **Error** | Assertion contradicted by the graph |
| **Warning** | Unsourced or uncertain information |
| **Info** | Improvement suggestion |

## Element references

The Neurone automatically inserts clickable references to graph elements in the generated text. Element names in **bold** in the report are linked to the corresponding element in the graph.

## Best practices

{{< hint warning >}}
- **Always review the report**: the Neurone generates a draft, not a final document
- **Verify assertions**: use the verification feature before distribution
- **Adapt the register**: choose the register suited to your audience
- **Complete manually**: add your own observations and personal conclusions
- **Use the conditional tense**: for unconfirmed hypotheses
{{< /hint >}}
