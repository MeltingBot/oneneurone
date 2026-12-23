<p align="center">
  <img src="media/OneNeurone.png" alt="OneNeurone" width="200" />
</p>

<h1 align="center">OneNeurone</h1>

<p align="center">
  <strong>Le Neurone propose, l'analyste dispose</strong><br/>
  Plugin IA pour <a target="_blank" href="https://github.com/MeltingBot/Zeroneurone">ZeroNeurone</a> — dialogue, extraction, analyse, rapports.
</p>

<p align="center">
  <img alt="Version" src="https://img.shields.io/badge/version-1.8.0-blue" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-5.9-3178C6" />
  <img alt="React" src="https://img.shields.io/badge/React-19-61DAFB" />
  <img alt="License" src="https://img.shields.io/badge/license-EUPL--1.2-blue" />
</p>

---

## Philosophie

> **Le Neurone propose, l'analyste dispose.**

- Le Neurone ne modifie jamais le graphe directement
- Aucune donnee n'est envoyee sans action explicite de l'utilisateur
- Local-first : fonctionne 100% hors-ligne avec Ollama ou LM Studio
- Si OneNeurone est retire, ZeroNeurone fonctionne a l'identique

## Fonctionnalites

| Phase | Fonctionnalite | Description |
|-------|---------------|-------------|
| 1 | **Dialogue** | Chat avec le graphe d'investigation en contexte. Streaming SSE, historique multi-conversations, instructions persistantes par dossier |
| 2 | **Extraction NER** | Extraction d'entites et relations depuis les elements selectionnes. Validation manuelle, fusion avec elements existants |
| 2 | **Multi-provider** | Ollama, LM Studio, Anthropic, OpenAI, Mistral, navigateur (WebLLM), endpoint custom |
| 3 | **Rapports** | Generation de brouillons selon 5 registres (judiciaire, renseignement, corporate, journalistique, CERT) + modeles personnalises de l'analyste. Consignes libres par generation, regeneration par section |
| 4 | **Impulsions** | Detection de patterns, lacunes, anomalies — algorithmique + IA. Persistance, interrogation contextuelle |
| 5 | **Analyse croisee** | Correspondances inter-enquetes : memes entites probables ou possibles (identifiants partages : e-mail, telephone, IBAN, IP...), homonymes possibles, signal de voisins communs, patterns structurels. Observations de l'IA verifiees. Historique d'analyses |
| 6 | **Coherence** | Doublons, contradictions, anomalies temporelles et de format |
| — | **Grands dossiers** | Au-dela de la fenetre du modele : dialogue par outils (recherche, fiche, voisins, chronologie, chemins...), impulsions et rapports a partir de signaux calcules sur tout le dossier, sans contexte coupe |

## Modes de deploiement

OneNeurone fonctionne en **deux modes** :

| Mode | Usage | Commande |
|------|-------|----------|
| **Workspace** | Developpement dans le monorepo | `npm run dev` |
| **Plugin externe** | Fichier `oneneurone.js` depose dans `dist/plugins/` de ZN | `npm run build:plugin` |

Le mode plugin produit un seul fichier, `oneneurone.js` (~17 MB) : assets (logo en base64), worker et modules charges a la demande (jszip pour les `.docx`) y sont inlines. ZN charge le plugin depuis une URL `blob:`, d'ou aucun fichier voisin ne peut etre resolu. React, ReactDOM, le runtime JSX et Dexie sont externalises : ZN les fournit et reecrit leurs imports au chargement.

Ce mode est appele a disparaitre : OneNeurone sera integre dans ZeroNeurone, et `npm run publish:plugin` n'est plus utilise.

## Architecture

```
OneNeurone (plugin)
    |
    |  importe depuis
    v
ZeroNeurone (peer dependency)
    |
    |  fournit
    v
pluginRegistry, stores, types, repositories
```

**Dependance unidirectionnelle** — ZN n'importe jamais depuis ON.

### Bridge HostAPI

En mode plugin externe, les imports directs de ZN ne sont pas possibles (blob URL). Le **HostAPI bridge** (`hostAPI.ts`) stocke les references aux API de ZN :

- `setHostAPI()` — appele au chargement du plugin avec les refs fournies par ZN
- `getHostAPI()` — utilise par les services et composants a la place des imports directs
- Stores, repositories, i18n, fileService, generateUUID — tous accessibles via le bridge

### Slots utilises

| Slot | Composant | Role |
|------|-----------|------|
| `app:global` | GlobalOverlay | Modales (Config, Analyse croisee, About) |
| `home:card` | — | Carte plugin sur la page d'accueil |
| `home:actions` | HomeActions | Boutons toolbar (Config, Analyse croisee) |
| `header:right` | CortexToggle | Bascule Mode Zero / Mode One |
| `panel:right` | CortexPanel | Panneau lateral (Dialogue, Impulsions, Extraction) |
| `contextMenu:element` | — | "Demander au Neurone", "Extraire entites" |
| `report:toolbar` | ReportAssist | Generation de brouillon |
| `report:sectionActions` | ReportSectionAssist | Regeneration de section |
| `keyboard:shortcuts` | — | Ctrl+Shift+N (toggle Cortex) |

### Stack technique

| Couche | Technologie |
|--------|------------|
| LLM | `fetch` natif (API compatible OpenAI) |
| Streaming | `ReadableStream` (SSE) |
| State | Zustand (store independant, lit les stores ZN) |
| Stockage | Dexie.js (base `oneneurone`, 9 tables) |
| i18n | Namespace `neurone.*`, 11 langues |
| UI | Tailwind CSS v4, Lucide React |

Aucun SDK LLM. Aucune lib CSS additionnelle.

## Providers supportes

| Provider | Type | Auth | Particularites |
|----------|------|------|---------------|
| **Ollama** | Local | Aucune | Defaut. `response_format: json_object` pour NER |
| **LM Studio** | Local | Aucune | Compatible OpenAI |
| **Anthropic** | Cloud | `x-api-key` | Blocs system + prompt caching (`cache_control`), SSE `content_block_delta` |
| **OpenAI** | Cloud | `Bearer` | `max_completion_tokens`, modeles reasoning (o1/o3/gpt-5) |
| **Mistral** | Cloud | `Bearer` | Compatible OpenAI, contenu en tableaux de parts |
| **Navigateur** | Local | Aucune | WebGPU (transformers.js). 100% hors-ligne, dans le navigateur |
| **Custom** | Configurable | Configurable | Tout endpoint compatible OpenAI |

Les providers cloud declenchent une **gate de previsualisation** : l'utilisateur voit exactement quelles donnees seront envoyees avant confirmation.

La **pseudonymisation** (optionnelle) remplace les PII par des pseudonymes types avant envoi cloud : noms d'entites et leurs variantes (nom de famille seul, casse, accents), emails/telephones/IBAN detectes dans les notes, proprietes et evenements, cles de proprietes sensibles reconnues dans les 11 langues. La carte de correspondance reste en memoire locale.

### Optimisation du contexte

Le contexte graphe est place dans un **bloc systeme dedie**, avant les instructions de tache :
- **Anthropic** : breakpoint `cache_control` — les tours de dialogue, regenerations et verifications relisent le contexte a 10% du prix
- **Local** (Ollama, LM Studio, WebLLM) : prefixe de prompt stable entre taches → reutilisation du KV-cache
- **Profils par tache** : rapport (sans index), analyse (sans extraits de documents), dialogue (complet)
- **Groupes homogenes** : les entites de meme type/proprietes (imports forensiques) sont serialisees en tables markdown
- Historique de dialogue plafonne aux 12 derniers messages envoyes au LLM

### Parametres NER avances

Accessibles dans la section **Avance** de la configuration Synapse :

| Parametre | Description |
|-----------|-------------|
| **Budget tokens** | Slider 2K→128K (pas fixes). Controle `num_predict` (Ollama) ou `max_tokens`. Augmentez si le LLM tronque les relations/evenements |
| **Format contexte** | Text (petits modeles), JSON (modeles avances), Compact (navigateur) |
| **GLiNER** | Pre-detection NER locale via ONNX (~150MB). Ameliore la precision de l'extraction LLM sans envoyer de donnees. Seuil de confiance configurable |

Pour Ollama, `num_ctx` est dimensionne via l'API native `/api/chat` sur la taille reelle du prompt plus le budget de sortie, sans jamais descendre sous 2x le budget configure.

## Structure du projet

```
oneneurone/
  src/
    components/      # 28 composants React
    services/        # 25 services (synapse, context, extraction, analyse, rapports, outils...)
    stores/          # neuroneStore.ts (Zustand)
    hooks/           # useNeurone.ts, useTranslation.ts
    types/           # neurone.ts (~280 types)
    db/              # neuroneDb.ts (Dexie, 9 tables)
    locales/         # 11 langues (fr, en, es, de, ca, eu, it, pl, pt, ua, nl)
    hostAPI.ts       # Bridge HostAPI (mode plugin externe)
    plugin.ts        # Entree workspace : imports directs ZN
    plugin-external.ts # Entree plugin : register(api) via HostAPI
    plugin-slots.ts  # Enregistrement slots (partage entre les 2 modes)
    main.tsx         # Bootstrap workspace : encapsule ZN
  prompts/           # 49 templates Markdown (pas dans le TypeScript)
  media/             # Assets (logo 1000px + 256px)
```

**~85 fichiers source** | **49 prompts** | **11 langues**

## Installation

```bash
# Dans le monorepo
cd neurone/
npm install

# Dev (demarre ZN + ON)
cd oneneurone/
npm run dev

# Build workspace
npm run build

# Build plugin externe
npm run build:plugin

# Typecheck
npm run typecheck
```

## Configuration

1. **Mode Zero** (defaut) — Aucune fonctionnalite IA visible
2. Cliquer sur "Neurone" dans le header → ouvre la configuration Synapse
3. Configurer le provider (ex: Ollama `http://localhost:11434`, modele `mistral`)
4. Tester la connexion → le bouton passe en **Mode One**
5. Le panneau Cortex devient accessible (toggle ou `Ctrl+Shift+N`)

### Override par enquete

Chaque enquete peut surcharger la configuration globale (provider, modele, tokens). Utile pour utiliser un modele plus puissant sur une enquete specifique.

## Prompts

Les prompts sont des fichiers Markdown dans `prompts/`, pas du TypeScript. Modifiables sans rebuild.

| Fichier | Usage |
|---------|-------|
| `dialogue-system.md` | Prompt systeme du dialogue (contexte complet) |
| `dialogue-system-compact.md` | Prompt systeme compact (petits modeles) |
| `dialogue-consignes.md` | Instructions persistantes de l'analyste (par dossier) |
| `ner*.md` | Extraction d'entites et relations (8 variantes metier) |
| `analysis.md` | Detection de patterns / impulsions |
| `cross-analysis.md` | Analyse croisee inter-enquetes |
| `coherence-*.md` | Analyse de coherence (doublons, contradictions) |
| `report-*.md` | Generation de rapports (5 registres) |
| `report-custom.md` | Cadre fixe des modeles personnalises de l'analyste |
| `report-consignes.md` | Consignes libres par generation |
| `report-section-regen.md` | Regeneration de section |
| `report-verify.md` | Verification croisee |

Le contexte graphe n'est plus interpole dans les prompts : il est fourni dans un bloc systeme separe (cacheable), entre balises `<INVESTIGATION_DATA>`. Variables interpolees restantes : `{{LANG}}`, `{{ANALYST_TEMPLATE}}`, `{{INSTRUCTIONS}}`, `{{REPORT_CONTENT}}`, etc.

## Tables Dexie

Base de donnees `oneneurone` (independante de ZN) :

| Table | Schema | Contenu |
|-------|--------|---------|
| `conversations` | `id, dossierId, updatedAt` | Historique de dialogue |
| `synapseOverrides` | `investigationId, dossierId` | Config provider par dossier |
| `extractions` | `id, dossierId, createdAt` | Resultats NER |
| `impulses` | `id, dossierId, type, dismissed, createdAt` | Impulsions d'analyse |
| `crossAnalyses` | `id, createdAt` | Analyses croisees |
| `coherenceReports` | `id, dossierId, analyzedAt` | Rapports de coherence |
| `reportTemplates` | `id, updatedAt` | Modeles de rapport personnalises |
| `dialoguePrefs` | `dossierId` | Instructions persistantes du dialogue |
| `documentRefs` | `[dossierId+sourceKey], dossierId` | References de documents donnees par l'analyste (provenance) |

## Raccourcis clavier

| Raccourci | Action |
|-----------|--------|
| `Ctrl+Shift+N` | Toggle panneau Cortex |
| `Ctrl+Shift+D` | Focus champ de dialogue |

Tous en 3 touches pour eviter les conflits avec ZN (2 touches).

## Collaboration (Y.js)

Le Neurone est **local a chaque client** :
- Elements valides depuis l'extraction → synchronises via Y.js (tag `source:neurone`)
- Dialogue, impulsions, analyses croisees → **non synchronises**
- Brouillons de rapport → synchronises via Y.Doc

## Export / Import

ON ajoute un dossier `neurone/` dans le ZIP d'export :
- `conversations.json` — historique de dialogue
- `impulses.json` — impulsions

Un ZIP OneNeurone importe dans un ZeroNeurone sans ON fonctionne normalement (le dossier `neurone/` est ignore).

Les **modeles de rapport personnalises** (globaux, non lies a un dossier) s'exportent et s'importent en JSON depuis le gestionnaire de modeles (menu de generation → "Gerer les modeles").

## Conventions

- **UI** : Dense, monochrome, pas d'emojis, pas de gradients, `rounded` uniquement
- **Icones** : Lucide React, 16px, monochrome
- **Tags** : Elements crees via le Neurone recoivent `source:neurone`
- **i18n** : Namespace `neurone.*`, meme structure que ZN
- **Imports** : Extensions `.ts`/`.tsx` obligatoires (`verbatimModuleSyntax`)

## Roadmap

- [x] Phase 1 — Dialogue avec contexte de graphe
- [x] Phase 2 — Extraction NER + multi-provider + privacy gate
- [x] Phase 3 — Generation de rapports (5 registres)
- [x] Phase 4 — Impulsions (patterns, lacunes, anomalies)
- [x] Phase 5 — Analyse croisee inter-enquetes
- [x] Phase 6 — Coherence (doublons, contradictions, anomalies temporelles)
- [ ] Phase 7 — Transcription audio/video

## Licence

OneNeurone est distribue sous la [Licence publique de l'Union europeenne (EUPL) v. 1.2](LICENSE). Copyright (c) 2026 Yann Pilpré.

ZeroNeurone est sous licence EUPL-1.2 depuis la version 3.0 ; les versions 2.x et antérieures restent sous licence MIT.
