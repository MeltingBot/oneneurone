---
title: "Discussion contextuelle"
weight: 1
---

# Discussion contextuelle

Le Neurone repond a vos questions en se basant exclusivement sur les donnees de votre graphe d'investigation. C'est le graphe qui parle.

## Utilisation

1. Basculez en **Mode One**
2. Ouvrez le panneau Cortex (`Ctrl+Shift+N` ou clic sur le bouton Neurone)
3. L'onglet **Discussion** est actif par defaut
4. Tapez votre question et appuyez sur Entree

## Exemples de questions

- *"Quels sont les liens entre Fontaine et la subvention ?"*
- *"Resume ce qu'on sait sur Holding LGF."*
- *"Qui apparait dans au moins 3 flux financiers ?"*
- *"Quels elements n'ont pas de source ?"*
- *"Si Fontaine est le commanditaire, qu'est-ce qu'on devrait trouver ?"*

## Contexte du graphe

Le Neurone recoit en contexte :

- Les **elements** (personnes, organisations, lieux, etc.) avec leurs proprietes, tags, dates et notes
- Les **liens** entre elements avec leur label, direction et proprietes
- Les **commentaires** des analystes
- Les **metriques** du graphe (centralite, clusters, ponts, noeuds isoles)
- La **timeline** des evenements

### Portee du contexte

- **Modeles locaux** (Ollama, LM Studio, Navigateur) : le contexte est **cible** --- seuls les elements pertinents a votre question sont envoyes (matching par mots-cles + voisins a 1 saut)
- **Modeles cloud** (Anthropic, OpenAI) : le contexte est **complet** en JSON structure --- le modele recoit l'integralite du graphe

## Conversations multiples

Vous pouvez gerer plusieurs conversations par investigation :

- Cliquez **+** pour creer une nouvelle conversation
- Utilisez le menu deroulant pour basculer entre conversations
- Chaque conversation conserve son historique complet

Les conversations sont persistees localement (base Dexie) et ne sont jamais synchronisees.

## Instructions du dossier

Vous pouvez definir des **instructions permanentes** propres a chaque dossier : style de reponse, priorites d'analyse, langue, niveau de detail.

1. Cliquez sur l'icone **reglages** (curseurs) dans la barre d'outils du dialogue
2. Redigez vos instructions --- *exemple : "Reponds de facon synthetique, concentre-toi sur le volet financier."*
3. Enregistrez

Les instructions sont appliquees a toutes les questions de ce dossier, y compris en mode hypothese. L'icone est coloree quand des instructions sont actives. Elles sont stockees localement et jamais synchronisees.

Comme les consignes de rapport, elles ne peuvent pas affaiblir les regles de factualite.

## Liens vers le graphe

Quand l'option **Liens entites** est activee (icone de chaine dans l'en-tete), les noms d'elements mentionnes dans les reponses du Neurone deviennent cliquables. Un clic centre le canvas sur l'element et le selectionne.

## Mode Hypothese

Par defaut, le Neurone s'en tient strictement aux donnees du graphe. Le **mode hypothese** lui permet de proposer des speculations plausibles au-dela des faits, clairement identifiees comme telles.

### Activation

Cliquez sur l'icone **ampoule** dans la barre d'outils du dialogue (a cote de l'icone liens entites). L'icone devient coloree quand le mode est actif.

### Fonctionnement

En mode hypothese, le Neurone :

- Distingue clairement **faits** et **hypotheses**
- Prefixe chaque hypothese avec un niveau de confiance (haute, moyenne, basse)
- Cite les donnees du graphe qui soutiennent l'hypothese
- Signale les elements qui pourraient contredire l'hypothese
- Suggere des **pistes d'investigation** pour verifier ou infirmer

### Exemples de questions

- *"Si Fontaine est le commanditaire, qu'est-ce qui serait coherent ?"*
- *"Quelle hypothese pourrait expliquer l'absence de lien entre X et Y ?"*
- *"Quels scenarios sont compatibles avec la timeline ?"*

{{< hint info >}}
Le mode hypothese est persiste --- il reste actif entre les sessions jusqu'a ce que vous le desactiviez.
{{< /hint >}}

## Menu contextuel

En Mode One, le menu contextuel sur un element du graphe propose :

- **Demander au Neurone** : ouvre le Cortex avec l'element pre-scope
- **Resumer les notes** : demande un resume des notes de l'element
- **Expliquer les connexions** : demande une analyse des liens de l'element

## Streaming

Les reponses arrivent en temps reel (streaming SSE). Vous pouvez :

- Voir la reponse se construire progressivement
- Cliquer **Stop** pour interrompre une reponse en cours

## Modeles recommandes pour le dialogue

| Modele | Qualite | Vitesse |
|---|---|---|
| Claude Sonnet 4.5 | Excellente | Rapide |
| GPT-4o | Excellente | Rapide |
| Mistral Nemo 12B | Bonne | Moyenne |
| Llama 3.1 8B | Correcte | Rapide |
| Mistral 7B | Correcte | Tres rapide |

{{< hint warning >}}
Les modeles de moins de 3B parametres sont deconseilles pour le dialogue d'investigation --- ils peuvent inventer des informations.
{{< /hint >}}
