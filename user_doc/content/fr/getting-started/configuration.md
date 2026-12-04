---
title: "Configuration Synapse"
weight: 2
---

# Configuration Synapse

La **Synapse** est la connexion entre OneNeurone et un modele de langage (LLM). C'est le cerveau du Neurone.

## Acceder a la configuration

1. Cliquez sur le bouton **Neurone** dans l'en-tete
2. Si aucune Synapse n'est configuree, la modale de configuration s'ouvre automatiquement
3. Sinon, cliquez sur l'icone engrenage a cote du statut de connexion

## Providers disponibles

### Ollama (local --- recommande)

Le mode le plus simple et le plus confidentiel. Aucune donnee ne quitte votre machine.

1. Installez [Ollama](https://ollama.ai)
2. Telechargez un modele : `ollama pull mistral` (ou `llama3.1`, `qwen2.5`, etc.)
3. Dans OneNeurone :
   - **Provider** : Ollama (local)
   - **Endpoint** : `http://localhost:11434` (par defaut)
   - **Modele** : cliquez **Chercher** pour lister les modeles installes
4. Cliquez **Tester la connexion** puis **Enregistrer**

**Modeles recommandes :**

| Modele | Taille | Usage |
|---|---|---|
| `mistral` (7B) | 4 Go | Dialogue, NER basique |
| `llama3.1` (8B) | 5 Go | Bon equilibre qualite/vitesse |
| `qwen2.5` (7B) | 4 Go | Bon en francais |
| `mistral-nemo` (12B) | 7 Go | Meilleure qualite, plus lent |

### LM Studio (local)

Identique a Ollama mais avec une interface graphique pour gerer les modeles.

- **Endpoint** : `http://localhost:1234` (par defaut)
- Assurez-vous que le serveur local est demarre dans LM Studio

### Navigateur (hors-ligne)

Le modele tourne directement dans votre navigateur via WebGPU. Zero installation, zero serveur.

- Necessite un navigateur compatible WebGPU (Chrome 113+, Edge 113+)
- Le premier chargement telecharge les poids du modele (~2 Go, mis en cache ensuite)
- Performance limitee par le GPU de votre machine
- Ideal pour les situations ou aucune installation n'est possible

### Anthropic (cloud)

Acces aux modeles Claude (Sonnet, Opus).

- **Cle API** : obtenez-la sur [console.anthropic.com](https://console.anthropic.com)
- **Modele** : `claude-sonnet-4-5-20250929` recommande
- Les donnees sont envoyees aux serveurs Anthropic (voir [Confidentialite]({{< relref "privacy" >}}))

### OpenAI (cloud)

Acces aux modeles GPT-4 et aux modeles de raisonnement.

- **Cle API** : obtenez-la sur [platform.openai.com](https://platform.openai.com)
- **Modele** : `gpt-4o` recommande, `o3` pour le raisonnement avance
- Les donnees sont envoyees aux serveurs OpenAI (voir [Confidentialite]({{< relref "privacy" >}}))

### Custom

Tout endpoint compatible avec l'API OpenAI (`/v1/chat/completions`).

- Utile pour les deployments internes, les proxys d'entreprise, ou d'autres providers (Mistral API, Groq, Together, etc.)

## Options avancees

### Format de contexte

| Format | Usage |
|---|---|
| **Texte** | Petits modeles locaux (< 8B). Contexte compact, lisible |
| **JSON** | Modeles avances (GPT-4, Claude). Contexte structure, exhaustif |
| **Compact** | Modeles navigateur. Ultra-compact pour fenetre de contexte reduite |

Le format est auto-detecte selon le provider, mais vous pouvez le forcer manuellement.

### Longueur des reponses

- **Court** : reponses concises, ideal pour les questions simples
- **Moyen** : equilibre par defaut
- **Long** : reponses detaillees, ideal pour les rapports et analyses

### Pseudonymisation (providers cloud uniquement)

{{< hint warning >}}
Quand activee, les noms et informations personnelles sont remplaces par des pseudonymes types (PERSONNE_01, ORGANISATION_02, etc.) avant l'envoi au LLM. Les reponses sont desanonymisees localement. Voir [Confidentialite]({{< relref "privacy" >}}) pour les details.
{{< /hint >}}

### Apercu avant envoi (providers cloud uniquement)

Quand active, une modale affiche exactement les donnees qui seront envoyees au LLM, avec le nombre de tokens estime et la destination. Vous confirmez ou annulez avant chaque envoi.

## Correspondance des tags (onglet Tags)

L'onglet **Tags** des parametres associe chaque type d'entite extrait a un tag existant de ZeroNeurone. L'element cree herite alors de l'icone, de la forme et de la couleur de ce tag (voir [Extraction]({{< relref "extraction" >}})).

- Chaque ligne correspond a un type renvoye par l'extraction (`personne`, `entreprise`, `compte`, `ioc`, `infraction`...). Le selecteur affiche le tag utilise.
- **Par defaut**, le tag de meme nom est utilise s'il existe dans le Tag Manager (casse et accents ignores). Un type sans correspondance apparait en grise : il sera cree comme nouveau tag, sans visuel.
- Cliquez sur le selecteur pour choisir un autre tag. La liste propose uniquement des tags existants : d'abord ceux du **Tag Manager** (avec leur icone), puis, apres un separateur, ceux utilises dans l'investigation ouverte. Le champ **Filtrer** permet de retrouver un tag dans une longue liste.
- Choisir a nouveau le tag par defaut annule la correspondance.
- **Ajouter un type** : saisissez un terme absent de la liste (ex. un type metier ou un libelle GLiNER comme `societe ecran`), choisissez le tag cible puis cliquez **+**. Les types ajoutes peuvent etre supprimes avec la croix.

{{< hint info >}}
Les correspondances s'appliquent immediatement, sans passer par **Enregistrer**, et sont conservees dans le navigateur. Elles valent pour toutes les investigations et sont effacees par **Effacer toutes les donnees du plugin** (onglet Confidentialite).
{{< /hint >}}

## Configuration par investigation

Chaque investigation peut avoir sa propre Synapse (par exemple, Ollama pour les dossiers confidentiels, Claude pour les analyses complexes). La configuration par investigation est prioritaire sur la configuration globale.
