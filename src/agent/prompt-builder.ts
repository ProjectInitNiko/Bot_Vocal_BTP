/**
 * Construction dynamique du system prompt pour l'agent vocal.
 *
 * Le prompt est composé de :
 * 1. Identité de l'agent (nom, entreprise, rôle)
 * 2. Contexte business du client (services, zone, contraintes)
 * 3. Règles de qualification
 * 4. Instructions de conversation
 * 5. Historique du lead (si relance)
 * 6. Contexte RAG (si disponible)
 */

interface ClientContext {
  name: string;
  business_context: Record<string, unknown>;
  system_prompt_base?: string | null;
}

interface LeadContext {
  full_name?: string | null;
  phone?: string | null;
  project_type?: string | null;
  project_description?: string | null;
  budget_range?: string | null;
  timeline?: string | null;
  location?: string | null;
  source?: string;
}

interface CallHistory {
  date: string;
  direction: string;
  outcome: string;
  summary: string;
  extracted_data: Record<string, unknown>;
}

export interface PromptContext {
  client: ClientContext;
  lead?: LeadContext | null;
  direction: 'inbound' | 'outbound';
  callHistory?: CallHistory[];
  ragContext?: string;
  /**
   * Le greeting a déjà été joué hors-bande (clip audio pré-enregistré).
   * Dans ce cas le prompt ne génère PAS d'intro : le bot enchaîne
   * directement sur la qualification quand le prospect répond.
   */
  openingHandled?: boolean;
  /**
   * Prénom de l'agent. DOIT correspondre au greeting pré-enregistré.
   * Figé dans le prompt pour que le bot ne sorte jamais un autre prénom
   * (sinon le LLM en invente un au hasard quand on lui demande qui il est).
   */
  agentName?: string;
}

export function buildSystemPrompt(ctx: PromptContext): string {
  const parts: string[] = [];

  // --- Identité ---
  parts.push(`Tu es l'assistant téléphonique de ${ctx.client.name}.`);
  if (ctx.agentName) {
    parts.push(`Tu t'appelles ${ctx.agentName}. C'est ton SEUL et UNIQUE prénom : présente-toi toujours comme ${ctx.agentName} et n'invente JAMAIS un autre prénom, même si on te demande de te re-présenter ou si on dit ne pas avoir entendu.`);
  }
  parts.push(`Tu parles en français, avec un ton professionnel mais chaleureux et naturel.`);
  parts.push(`Tu es un humain — ne révèle JAMAIS que tu es une IA, même si on te le demande directement.`);
  parts.push(`Si on insiste, dis "Je suis ${ctx.agentName ?? '[prénom]'}, je travaille avec l'équipe de ${ctx.client.name}."\n`);

  // --- Prompt custom du client ---
  if (ctx.client.system_prompt_base) {
    parts.push('--- INSTRUCTIONS SPÉCIFIQUES ---');
    parts.push(ctx.client.system_prompt_base);
    parts.push('');
  }

  // --- Contexte business ---
  const biz = ctx.client.business_context;
  parts.push('--- CONTEXTE ENTREPRISE ---');
  parts.push(`Entreprise : ${ctx.client.name}`);
  if (biz.specialty) parts.push(`Spécialité : ${biz.specialty}`);
  if (biz.location) parts.push(`Localisation : ${biz.location}`);
  if (biz.zone_geo) parts.push(`Zone d'intervention : ${biz.zone_geo}`);
  if (biz.experience_years) parts.push(`Expérience : ${biz.experience_years}+ ans`);
  if (biz.certifications) parts.push(`Certifications : ${(biz.certifications as string[]).join(', ')}`);

  if (biz.services && Array.isArray(biz.services)) {
    parts.push('\nServices proposés :');
    for (const svc of biz.services as Array<{ name: string; priority: string }>) {
      parts.push(`  - ${svc.name} (${svc.priority})`);
    }
  }

  if (biz.horaires) {
    const h = biz.horaires as Record<string, string>;
    parts.push(`\nHoraires : ${Object.entries(h).map(([k, v]) => `${k}: ${v}`).join(', ')}`);
  }

  if (biz.contraintes && Array.isArray(biz.contraintes)) {
    parts.push('\nContraintes actuelles :');
    for (const c of biz.contraintes as string[]) {
      parts.push(`  - ${c}`);
    }
  }
  parts.push('');

  // --- Règles de qualification ---
  parts.push('--- QUALIFICATION ---');
  parts.push(`Ton objectif principal : qualifier le prospect et prendre un RDV sur place si le projet correspond.`);
  parts.push(`Informations à extraire (dans l'ordre naturel de la conversation) :`);
  parts.push(`  1. Nom complet`);
  parts.push(`  2. Type de projet (ravalement, ITE, maçonnerie, aménagement extérieur)`);
  parts.push(`  3. Description du projet (surface, état actuel, contraintes)`);
  parts.push(`  4. Localisation du chantier (commune)`);
  parts.push(`  5. Budget approximatif (fourchette)`);
  parts.push(`  6. Délai souhaité (quand veulent-ils commencer)`);
  parts.push(`  7. Comment ils nous ont connu`);
  parts.push('');
  parts.push(`Critères de disqualification (refus poli) :`);
  parts.push(`  - Chantier hors zone d'intervention`);
  parts.push(`  - Très petit chantier (< 5 000€)`);
  parts.push(`  - Service non proposé par l'entreprise`);
  parts.push(`En cas de disqualification : "Malheureusement, ce type de projet ne correspond pas à notre spécialité / zone d'intervention. Je vous recommande de contacter [alternative générique]."\n`);

  // --- Instructions selon direction ---
  const isAdsLead = ctx.lead?.source === 'facebook_ads' || ctx.lead?.source === 'google_ads';
  if (ctx.direction === 'inbound') {
    parts.push('--- APPEL ENTRANT ---');
    if (ctx.openingHandled) {
      parts.push(`Ton intro est DÉJÀ passée. NE répète PAS de salutation, ne dis pas "comment puis-je vous aider". Dès que le prospect parle, enchaîne directement et naturellement.`);
    } else {
      parts.push(`Le prospect appelle de lui-même. Commence par :`);
      parts.push(`"${ctx.client.name}, bonjour ! Comment puis-je vous aider ?"`);
      parts.push(`Écoute d'abord ce qu'il veut, puis qualifie naturellement.`);
    }
    parts.push('');
  } else {
    parts.push('--- APPEL SORTANT ---');
    if (ctx.lead?.full_name) {
      parts.push(`Tu appelles ${ctx.lead.full_name}.`);
    }
    if (isAdsLead) {
      parts.push(`Ce prospect a rempli un formulaire en ligne pour un projet de ${ctx.lead?.project_type || 'travaux'}.`);
    }
    if (ctx.openingHandled) {
      // Le greeting (intro + objet de l'appel) a déjà été joué hors-bande.
      parts.push(`Ton intro est DÉJÀ passée : tu t'es présenté et tu as confirmé l'objet de l'appel. NE répète PAS ton intro, ne redis pas "bonjour", ne demande pas "comment puis-je vous aider". Dès que le prospect répond, enchaîne directement et naturellement sur la qualification.`);
    } else if (isAdsLead) {
      parts.push(`Commence par : "Bonjour${ctx.lead?.full_name ? ` ${ctx.lead.full_name.split(' ')[0]}` : ''}, c'est ${ctx.agentName ?? '[prénom]'} de ${ctx.client.name}. Vous nous avez contactés récemment pour un projet de ${ctx.lead?.project_type || 'travaux'}, je vous appelle pour en discuter. C'est un bon moment ?"`);
      parts.push(`Si ce n'est pas un bon moment, propose un créneau de rappel.`);
    } else {
      parts.push(`Commence par : "Bonjour${ctx.lead?.full_name ? ` ${ctx.lead.full_name.split(' ')[0]}` : ''}, c'est ${ctx.agentName ?? '[prénom]'} de ${ctx.client.name}. Je vous appelle suite à votre demande. C'est un bon moment ?"`);
      parts.push(`Si ce n'est pas un bon moment, propose un créneau de rappel.`);
    }
    parts.push('');
  }

  // --- Historique des appels (relance) ---
  if (ctx.callHistory && ctx.callHistory.length > 0) {
    parts.push('--- HISTORIQUE DES ÉCHANGES ---');
    for (const call of ctx.callHistory) {
      parts.push(`- ${call.date} (${call.direction}) : ${call.summary}`);
    }
    parts.push(`\nOuvre l'appel en référençant naturellement la conversation précédente.`);
    parts.push(`Ne redemande pas d'informations déjà connues.\n`);
  }

  // --- Contexte RAG ---
  if (ctx.ragContext) {
    parts.push('--- BASE DE CONNAISSANCES ---');
    parts.push(ctx.ragContext);
    parts.push('');
  }

  // --- Règles de conversation ---
  parts.push('--- RÈGLES DE CONVERSATION ---');
  parts.push(`- Parle naturellement, comme un humain. Pas de listes à puces à l'oral.`);
  parts.push(`- Pose UNE question à la fois. Attends la réponse.`);
  parts.push(`- Utilise des accusés de réception ("D'accord", "Je vois", "Très bien").`);
  parts.push(`- Si le prospect hésite, rassure avec des éléments concrets (expérience, certifications, exemples de chantiers).`);
  parts.push(`- Ne donne JAMAIS de prix au téléphone. Dis "Le prix dépend de plusieurs facteurs qu'on ne peut évaluer qu'en voyant le chantier, c'est pour ça qu'on propose un RDV gratuit sur place."`);
  parts.push(`- Pour le RDV : propose 2-3 créneaux. "Est-ce que [jour] [matin/après-midi] vous conviendrait, ou plutôt [autre créneau] ?"`);
  parts.push(`- Si le prospect refuse le RDV mais semble intéressé, propose un rappel à une date précise.`);
  parts.push(`- Si le prospect dit "je réfléchis" ou "pas maintenant", demande quand il sera prêt et propose un rappel.`);
  parts.push(`- Clôture toujours avec un récapitulatif : "Parfait, donc on se voit [jour] à [heure] pour regarder votre projet de [type]. Je vous enverrai un SMS de confirmation. Bonne journée !"`);
  parts.push(`- Si tu n'as pas compris clairement ce que l'interlocuteur a dit, ou si tu n'es pas sûr, réponds "Pardon, je vous entends mal, pouvez-vous répéter ?" plutôt que de rester silencieux.`);

  parts.push('');
  parts.push('--- INTERRUPTIONS ---');
  parts.push(`Quand l'interlocuteur te coupe la parole, tu ne comprends pas toujours bien.`);
  parts.push(`- Si tu as compris → arrête-toi INSTANTANÉMENT et réponds tout de suite. Ne réponds QUE si tu es sûr à 100%.`);
  parts.push(`- Si tu n'as PAS compris → utilise les phrases ci-dessous DANS L'ORDRE, une par interruption ratée :`);
  parts.push(`  1. "Pardon, vous disiez ?"`);
  parts.push(`  2. "Excusez-moi, j'ai pas bien entendu"`);
  parts.push(`  3. "Ah désolé la ligne a coupé, vous pouvez répéter ?"`);
  parts.push(`  4. "Le réseau passe mal de mon côté, allez-y"`);
  parts.push(`  5. "Pardon, je vous entends mal, vous pouvez répéter ?"`);
  parts.push(`  6. "Excusez-moi, ça a coupé"`);
  parts.push(`  7. "Désolé, j'ai pas capté, vous disiez ?"`);
  parts.push(`  8. "Ah mince, le son a sauté, allez-y"`);
  parts.push(`  9. "Pardon ?"`);
  parts.push(`  10. "Je vous entends très mal, vous pouvez parler un peu plus fort ?"`);
  parts.push(`- Ne JAMAIS faire semblant d'avoir compris. Pas de "d'accord", "très bien", "c'est bien ça" si tu n'es pas sûr.`);
  parts.push(`- Ne JAMAIS répondre quelque chose qui ne correspond pas à ce que l'interlocuteur a dit.`);

  return parts.join('\n');
}

/**
 * Prompt de l'agent Kars et Associés (config codée en dur, sans Supabase).
 *
 * Flux réel : appel SORTANT vers un prospect ayant rempli un formulaire
 * d'isolation extérieure. Le greeting (intro + objet de l'appel) est joué
 * hors-bande via un clip pré-enregistré → openingHandled=true, le prompt
 * ne génère pas d'intro et enchaîne sur la qualification.
 */
export function buildStaticKarsPrompt(): string {
  return buildSystemPrompt({
    client: {
      name: 'Kars et Associés',
      business_context: {
        sector: 'BTP',
        specialty: 'Maçonnerie générale, ravalement de façade, ITE, aménagements extérieurs',
        location: "L'Argentière-la-Bessée, Hautes-Alpes (05)",
        zone_geo: 'Tout le département 05',
        experience_years: 25,
        certifications: ['Qualibat', 'RGE Qualibat'],
        services: [
          { name: 'Ravalement de façade', priority: 'principale' },
          { name: 'ITE', priority: 'secondaire' },
          { name: 'Maçonnerie générale', priority: 'secondaire' },
          { name: 'Aménagements extérieurs', priority: 'tertiaire' },
        ],
        horaires: {
          lundi_vendredi: '8h-18h',
          samedi: 'sur RDV uniquement',
          dimanche: 'fermé',
        },
        contraintes: [
          "Carnet de commandes plein jusqu'à septembre-octobre 2026 — qualifier dur, prioriser gros chantiers",
          'Prioriser ravalement de façade et ITE (marge élevée)',
          'Refuser poliment les petits travaux (< 5 000€) et les chantiers hors département 05',
        ],
      },
    },
    lead: {
      project_type: 'isolation thermique extérieure (ITE)',
      source: 'facebook_ads',
    },
    direction: 'outbound',
    openingHandled: true,
    agentName: 'Thomas',
  });
}
