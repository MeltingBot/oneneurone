---
title: "Generation de rapports"
weight: 3
---

# Generation de rapports

Le Neurone genere des brouillons complets de rapports a partir des donnees du graphe, adaptes au registre professionnel de votre choix. L'analyste passe de redacteur a relecteur.

## Registres disponibles

| Registre | Destinataire type | Style |
|---|---|---|
| **Judiciaire** | Magistrat, OPJ | Formel, precis, references juridiques, conditionnel pour les hypotheses |
| **Renseignement** | Analystes SR, decideurs | Synthetique, structure, niveaux de confiance, recommandations |
| **Corporate** | Direction, compliance | Professionnel, factuel, impact business, plan d'action |
| **Journalistique** | Redaction, public | Narratif, accessible, sources citees, chronologique |
| **CERT / SOC** | Equipe securite | Technique, IOC, timeline, recommandations de remediation |

## Generer un rapport

1. Ouvrez le **rapport** dans ZeroNeurone
2. Dans la barre d'outils, cliquez **Generer avec le Neurone**
3. Choisissez le registre (ou un de vos modeles personnalises)
4. Renseignez si besoin des **consignes** pour cette generation (facultatif)
5. Si vous utilisez un provider cloud, l'apercu de confidentialite s'affiche
6. Le rapport se genere en streaming --- vous voyez les sections apparaitre progressivement
7. Cliquez **Inserer dans le rapport** pour ajouter les sections generees

## Consignes de generation

A chaque generation, un champ **Consignes** facultatif permet de preciser le cadrage sans creer de modele : destinataire, angle, longueur, points a developper, elements a ecarter.

> *Exemple : "Rapport destine au parquet, insister sur le volet financier, 2 pages maximum."*

Les dernieres consignes du dossier sont gardees et reprises a la generation suivante, quel que soit le registre. Elles partent avec l'export ZIP du dossier et reviennent a son import. Videz le champ pour repartir sans consigne.

Les consignes orientent le contenu et le ton, mais ne peuvent pas affaiblir les regles de factualite : le Neurone n'invente rien et signale les lacunes.

## Modeles personnalises

Vous pouvez creer vos propres modeles de rapport, en plus des 5 registres natifs.

### Creer un modele

1. Menu de generation → **Gerer les modeles**
2. Cliquez **Nouveau modele**
3. Donnez un nom et redigez le prompt : structure attendue, ton, destinataire, sections
4. Enregistrez --- le modele apparait dans le menu de generation, sous les registres natifs

Le prompt du modele est du texte libre. Les donnees du graphe et les regles de factualite (rien d'invente, lacunes signalees, format des sections) sont ajoutees automatiquement --- inutile de les decrire.

### Partager des modeles

Le gestionnaire de modeles permet d'**exporter** vos modeles en fichier JSON et de les **importer** sur un autre poste. A l'import, un modele portant le meme nom est mis a jour, sinon il est cree.

{{< hint info >}}
Les modeles personnalises sont globaux (non lies a un dossier) et stockes localement. Ils ne sont jamais synchronises.
{{< /hint >}}

## Regenerer une section

Chaque section du rapport dispose d'un bouton **Regenerer cette section** qui permet de la regenerer independamment sans toucher au reste du rapport.

## Verification de rapport

Le bouton **Verifier le rapport** lance une analyse croisee entre le contenu du rapport et les donnees du graphe. Le Neurone detecte :

| Severite | Type de probleme |
|---|---|
| **Erreur** | Affirmation contredite par le graphe |
| **Attention** | Information non sourcee ou incertaine |
| **Info** | Suggestion d'amelioration |

## References aux elements

Le Neurone insere automatiquement des references cliquables vers les elements du graphe dans le texte genere. Les noms d'elements en **gras** dans le rapport sont lies a l'element correspondant dans le graphe.

## Bonnes pratiques

{{< hint warning >}}
- **Relisez toujours le rapport** : le Neurone genere un brouillon, pas un document final
- **Verifiez les affirmations** : utilisez la fonction de verification avant diffusion
- **Adaptez le registre** : choisissez le registre adapte a votre destinataire
- **Completez manuellement** : ajoutez vos observations et conclusions personnelles
- **Utilisez le conditionnel** : pour les hypotheses non confirmees
{{< /hint >}}
