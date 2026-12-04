---
title: "Installation"
weight: 1
---

# Installation

## Prerequisites

- **ZeroNeurone** version 2.15.4 or higher
- A modern browser (Chrome, Firefox, Edge, Safari)
- For local mode: [Ollama](https://ollama.ai) or [LM Studio](https://lmstudio.ai) installed on your machine

## Installing the plugin

### External plugin mode (recommended)

1. Download the `oneneurone.js` file from the [GitHub repository](https://github.com/YPSI-SAS/oneneurone/)
2. Place it in the `plugins/` folder of your ZeroNeurone installation (next to `index.html`)
3. Edit the `plugins/manifest.json` file to add the entry:

```json
{
  "plugins": [
    {
      "id": "oneneurone",
      "file": "oneneurone.js",
      "name": "OneNeurone",
      "description": "The Neurone proposes, the analyst decides"
    }
  ]
}
```

4. Reload the page

The plugin is immediately active. A **Neurone** button appears in the header of each investigation.

### Workspace mode (developers)

If you have access to the monorepo:

```bash
# From the monorepo root
npm install
npm run dev
```

OneNeurone loads automatically when ZeroNeurone starts in development mode.

## Verification

After installation, you should see:

- The **Mode Zero / Mode One** button in the investigation header
- The application works normally even with the plugin present --- in Mode Zero, no AI features are active

## Uninstallation

To remove OneNeurone:

1. Delete the `oneneurone.js` file from the `plugins/` folder
2. Remove the corresponding entry from `plugins/manifest.json`
3. Reload the page

{{< hint info >}}
ZeroNeurone works identically with or without OneNeurone. Elements created via the Neurone (tagged `source:neurone`) remain in the graph as normal elements.
{{< /hint >}}
