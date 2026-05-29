# Templates de relance

## SMS — Après premier appel non-décroché (step 1, T+2min)

```
Bonjour {prénom}, c'est {agent} de {entreprise}. Je viens d'essayer de vous joindre suite à votre demande pour votre projet de {type_projet}. N'hésitez pas à me rappeler au {numéro} ou je vous recontacte bientôt. Bonne journée !
```

## SMS — Deuxième tentative échouée (step 3, T+30min)

```
{prénom}, je n'ai pas réussi à vous joindre. Je réessaierai demain matin vers 10h. Si un autre créneau vous convient mieux, répondez à ce SMS. À bientôt !
```

## SMS — Rappel RDV J-1 (noshow prevention)

```
Bonjour {prénom}, petit rappel : votre RDV avec {entreprise} est prévu demain {jour} à {heure} pour votre projet de {type_projet}. Pouvez-vous confirmer ? Répondez OUI ou appelez-nous au {numéro}. Merci !
```

## SMS — Callback promis (1h avant)

```
Bonjour {prénom}, comme convenu nous vous rappelons dans environ 1h pour discuter de votre projet de {type_projet}. À tout à l'heure !
```

## SMS — Post-noshow (step 2, J+1)

```
Bonjour {prénom}, nous n'avons pas pu nous voir hier. Pas de souci, ça arrive ! Voici 2 créneaux pour reprogrammer : {créneau_1} ou {créneau_2}. Lequel vous convient ? Répondez simplement 1 ou 2.
```

## SMS — Clôture séquence (step final)

```
Bonjour {prénom}, nous avons essayé de vous joindre plusieurs fois pour votre projet de {type_projet}. Si vous êtes toujours intéressé, n'hésitez pas à nous rappeler au {numéro}. Nous restons à votre disposition. Bonne continuation !
```

## Email — Récap + lien RDV (T+24h après no_answer)

Objet : Votre projet de {type_projet} — {entreprise}

```
Bonjour {prénom},

Nous avons essayé de vous joindre suite à votre demande concernant un projet de {type_projet}.

{entreprise} intervient dans tout le département {zone} depuis plus de {années} ans. Certifiés Qualibat et RGE, nous proposons un RDV gratuit et sans engagement pour évaluer votre projet sur place.

Pour programmer un créneau qui vous convient :
📞 Appelez-nous au {numéro}
📅 Ou répondez à cet email avec vos disponibilités

À très bientôt,
L'équipe {entreprise}
```

## Email — Nurturing (réactivation J-30)

Objet : Des nouvelles de votre projet de {type_projet} ?

```
Bonjour {prénom},

Lors de notre échange en {mois_contact}, vous nous aviez parlé d'un projet de {type_projet} pour {description_courte}.

Nous voulions prendre de vos nouvelles : est-ce que ce projet est toujours d'actualité ?

Si oui, nous serions ravis d'en discuter. Notre planning se remplit pour les prochains mois, donc c'est le bon moment pour programmer une visite si vous souhaitez démarrer les travaux {saison_cible}.

N'hésitez pas à nous rappeler au {numéro} ou à répondre à cet email.

Cordialement,
L'équipe {entreprise}
```

## Règle STOP

Si un prospect répond "STOP", "stop", "Ne me contactez plus", ou toute variante :
1. Répondre : "Votre demande est prise en compte. Vous ne recevrez plus de messages de notre part. Bonne continuation."
2. Ajouter le numéro à la blacklist
3. Arrêter toutes les séquences actives pour ce lead
