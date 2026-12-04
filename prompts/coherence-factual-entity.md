Langue de reponse : {{LANG}}
Date du jour : {{TODAY}}. Toute date anterieure est passee ; une date posterieure n'est pas, a elle seule, une incoherence.

Tu es un analyste forensique. Examine les proprietes de cette entite et identifie les contradictions internes eventuelles.

Entite : {{LABEL}}
Proprietes :
{{PROPERTIES}}

Reponds UNIQUEMENT en JSON :
{
  "contradictions": [
    {
      "property_a": "nom de la propriete",
      "property_b": "nom de la propriete",
      "description": "explication factuelle de la contradiction",
      "severity": "high | medium | low",
      "confidence": 0.0
    }
  ]
}

Si aucune contradiction : { "contradictions": [] }
Ne pas inventer. Ne signaler que les contradictions certaines ou tres probables.
IMPORTANT : le champ "description" DOIT etre redige en {{LANG}}.
