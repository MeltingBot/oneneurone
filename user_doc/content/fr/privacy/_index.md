---
title: "Confidentialite"
weight: 3
---

# Confidentialite

OneNeurone est concu selon le principe **local-first** : vos donnees d'investigation restent sur votre machine sauf action explicite de votre part.

## Ou sont les donnees ?

| Donnee | Stockage | Synchronisee ? |
|---|---|---|
| Graphe d'investigation | IndexedDB (ZeroNeurone) | Oui, via Y.js si collaboratif |
| Conversations du dialogue | IndexedDB (OneNeurone) | Non |
| Impulsions | IndexedDB (OneNeurone) | Non |
| Analyses croisees | IndexedDB (OneNeurone) | Non |
| Configuration Synapse | localStorage (chiffre AES-GCM) | Non |
| Cles API | localStorage (chiffre AES-GCM) | Non |

## Providers locaux vs cloud

### Providers locaux (Ollama, LM Studio, Navigateur)

- Le LLM tourne sur votre machine ou dans votre navigateur
- **Aucune donnee ne quitte votre poste**
- Pas de pseudonymisation necessaire
- Pas d'apercu avant envoi necessaire
- C'est le mode recommande pour les enquetes sensibles

### Providers cloud (Anthropic, OpenAI, Custom)

- Les donnees du graphe sont envoyees a un serveur externe pour traitement
- Deux mecanismes de protection sont disponibles :

#### Pseudonymisation

Quand activee, avant chaque envoi au cloud :

1. Les noms de personnes sont remplaces par `PERSONNE_01`, `PERSONNE_02`, etc.
2. Les noms d'organisations par `ORGANISATION_01`, etc.
3. Les lieux par `LIEU_01`, etc.
4. De meme pour : vehicules, telephones, emails, documents, comptes bancaires, adresses, IBAN, le nom de l'analyste et le nom de l'enquete
5. Le LLM repond avec les pseudonymes
6. Les pseudonymes sont remplaces localement par les vrais noms dans la reponse

La carte de pseudonymisation n'est jamais envoyee au cloud. Elle reste integralement en memoire locale.

#### Apercu avant envoi

Quand active, une modale affiche :

- Les donnees exactes qui seront envoyees (apres pseudonymisation si active)
- Le nombre de tokens estime
- La destination (serveur du provider)
- Un bouton **Confirmer** ou **Annuler**

Vous gardez un controle total sur chaque envoi.

#### Cache de prompt (Anthropic)

Pour reduire les couts, le contexte du graphe envoye a Anthropic est marque comme cacheable : Anthropic le conserve dans un cache ephemere cote serveur (environ 5 minutes, renouvele a chaque utilisation) afin de ne pas refacturer les memes donnees a chaque tour de dialogue. Ce cache ne change pas la nature des donnees envoyees --- la pseudonymisation, si elle est active, s'applique avant.

## Chiffrement des secrets

Les cles API sont chiffrees en AES-GCM-256 dans localStorage :

- La cle de chiffrement (CryptoKey) est stockee dans IndexedDB, non-extractable
- Les valeurs chiffrees apparaissent comme `$SEALED$...` dans le localStorage
- Ce chiffrement protege contre l'inspection casuelle (DevTools, XSS basique)
- Il ne protege pas contre un attaquant avec un acces complet au navigateur

## Purge des donnees

**Parametres > OneNeurone > Effacer toutes les donnees** supprime :

- Toutes les conversations
- Toutes les impulsions
- Toutes les analyses croisees
- Le cache de resultats
- Les configurations Synapse
- Les cles de chiffrement

Les elements crees via le Neurone et valides dans le graphe (tagges `source:neurone`) ne sont **pas** supprimes --- ils appartiennent desormais a l'investigation.

## Elements crees par le Neurone

Tout element insere dans le graphe par le Neurone recoit le tag `source:neurone`. Ce tag permet de :

- Filtrer les elements generes par IA
- Auditer les ajouts du Neurone
- Distinguer les elements saisis manuellement de ceux proposes par le Neurone
