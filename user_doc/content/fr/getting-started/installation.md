---
title: "Installation"
weight: 1
---

# Installation

## Prerequis

- **ZeroNeurone** version 2.15.4 ou superieure
- Un navigateur moderne (Chrome, Firefox, Edge, Safari)
- Pour le mode local : [Ollama](https://ollama.ai) ou [LM Studio](https://lmstudio.ai) installe sur votre machine

## Installation du plugin

### Mode plugin externe (recommande)

1. Telechargez le fichier `oneneurone.js` depuis le [depot GitHub](https://github.com/YPSI-SAS/oneneurone/)
2. Placez-le dans le dossier `plugins/` de votre installation ZeroNeurone (a cote de `index.html`)
3. Editez le fichier `plugins/manifest.json` pour ajouter l'entree :

```json
{
  "plugins": [
    {
      "id": "oneneurone",
      "file": "oneneurone.js",
      "name": "OneNeurone",
      "description": "Le Neurone propose, l'analyste dispose"
    }
  ]
}
```

4. Rechargez la page

Le plugin est immediatement actif. Un bouton **Neurone** apparait dans l'en-tete de chaque investigation.

### Mode workspace (developpeurs)

Si vous avez acces au monorepo :

```bash
# Depuis la racine du monorepo
npm install
npm run dev
```

OneNeurone se charge automatiquement au demarrage de ZeroNeurone en mode developpement.

## Verification

Apres installation, vous devriez voir :

- Le bouton **Mode Zero / Mode One** dans l'en-tete d'une investigation
- L'application fonctionne normalement meme si le plugin est present --- en Mode Zero, aucune fonctionnalite IA n'est active

## Desinstallation

Pour retirer OneNeurone :

1. Supprimez le fichier `oneneurone.js` du dossier `plugins/`
2. Retirez l'entree correspondante dans `plugins/manifest.json`
3. Rechargez la page

{{< hint info >}}
ZeroNeurone fonctionne identiquement avec ou sans OneNeurone. Les elements crees via le Neurone (tagges `source:neurone`) restent dans le graphe comme des elements normaux.
{{< /hint >}}
