/**
 * Handler de fin de session vocale.
 *
 * Responsabilités :
 * 1. Sauvegarder le transcript complet
 * 2. Calculer la durée et les coûts
 * 3. Mettre à jour le call dans Supabase
 * 4. Mettre à jour le lead avec les données extraites
 * 5. Déclencher l'analyse post-call (async)
 * 6. Créer une séquence de follow-up si nécessaire
 */

import { supabase } from '../../services/supabase.js';
import { logger } from '../../lib/logger.js';

interface TranscriptEntry {
  role: 'agent' | 'user';
  text: string;
  timestamp_ms: number;
}

interface SessionEndData {
  callId: string;
  leadId?: string;
  transcript: TranscriptEntry[];
  toolsCalled: Array<{ name: string; args: unknown; result: unknown }>;
  extractedData: Record<string, unknown>;
  outcome: string;
  startedAt: Date;
}

export async function handleSessionEnd(data: SessionEndData) {
  const {
    callId,
    leadId,
    transcript,
    toolsCalled,
    extractedData,
    outcome,
    startedAt,
  } = data;

  const endedAt = new Date();
  const durationSeconds = Math.round((endedAt.getTime() - startedAt.getTime()) / 1000);

  // Calculer les coûts estimés
  const durationMinutes = durationSeconds / 60;
  const costBreakdown = {
    twilio: Math.round(durationMinutes * 0.01 * 100) / 100, // ~0.01$/min
    livekit: Math.round(durationMinutes * 0.004 * 100) / 100, // ~0.004$/min
    gemini: Math.round(durationMinutes * 0.07 * 100) / 100, // ~0.07$/min
    claude: toolsCalled.some((t) => t.name === 'consult_expert') ? 0.03 : 0,
    total: 0,
  };
  costBreakdown.total = Object.values(costBreakdown).reduce((a, b) => a + b, 0);

  // 1. Mettre à jour le call
  const { error: callError } = await supabase
    .from('calls')
    .update({
      ended_at: endedAt.toISOString(),
      duration_seconds: durationSeconds,
      transcript,
      outcome,
      extracted_data: extractedData,
      tools_called: toolsCalled,
      cost_breakdown: costBreakdown,
    })
    .eq('id', callId);

  if (callError) {
    logger.error({ callId, error: callError }, 'Failed to update call');
  }

  // 2. Mettre à jour le lead
  if (leadId) {
    const leadUpdate: Record<string, unknown> = {
      last_contact_at: endedAt.toISOString(),
    };

    // Mettre à jour les champs extraits
    if (extractedData.project_type) leadUpdate.project_type = extractedData.project_type;
    if (extractedData.project_description) leadUpdate.project_description = extractedData.project_description;
    if (extractedData.budget_range) leadUpdate.budget_range = extractedData.budget_range;
    if (extractedData.timeline) leadUpdate.timeline = extractedData.timeline;
    if (extractedData.location) leadUpdate.location = extractedData.location;
    if (extractedData.full_name) leadUpdate.full_name = extractedData.full_name;

    // Mettre à jour le status selon l'outcome
    switch (outcome) {
      case 'booked':
        leadUpdate.status = 'booked';
        leadUpdate.booked_at = endedAt.toISOString();
        break;
      case 'qualified':
        leadUpdate.status = 'qualified';
        break;
      case 'refused':
        leadUpdate.status = 'refused';
        break;
      case 'no_answer':
      case 'voicemail':
      case 'busy':
        // Status reste inchangé, le follow-up scheduler gère
        break;
      default:
        leadUpdate.status = 'contacted';
    }

    if (extractedData.qualification_score) {
      leadUpdate.qualification_score = extractedData.qualification_score;
    }

    await supabase.from('leads').update(leadUpdate).eq('id', leadId);
  }

  // 3. Créer une séquence de follow-up si nécessaire
  if (leadId && shouldCreateFollowUp(outcome, extractedData)) {
    await createFollowUpSequence(leadId, callId, outcome, extractedData);
  }

  logger.info({
    callId,
    leadId,
    outcome,
    durationSeconds,
    cost: costBreakdown.total,
  }, 'Session ended');

  // 4. Déclencher l'analyse post-call (fire & forget)
  // Sera fait par le worker post-call-analysis via un cron ou un trigger
  // Pour l'instant on marque juste le flag
  await supabase
    .from('calls')
    .update({ follow_up_created: true })
    .eq('id', callId);

  return { callId, durationSeconds, cost: costBreakdown.total };
}

function shouldCreateFollowUp(
  outcome: string,
  extractedData: Record<string, unknown>,
): boolean {
  return ['no_answer', 'voicemail', 'busy', 'callback'].includes(outcome)
    || !!extractedData.callback_date
    || outcome === 'qualified'; // qualified mais pas booké → nurturing
}

async function createFollowUpSequence(
  leadId: string,
  callId: string,
  outcome: string,
  extractedData: Record<string, unknown>,
) {
  // Déterminer le type de séquence
  let sequenceType: string;
  let maxSteps: number;
  let nextActionAt: Date;
  let nextActionType: string;
  let metadata: Record<string, unknown> = {};

  if (extractedData.callback_date) {
    sequenceType = 'callback_promised';
    maxSteps = 2;
    nextActionAt = new Date(extractedData.callback_date as string);
    // SMS 1h avant le callback promis
    nextActionAt.setHours(nextActionAt.getHours() - 1);
    nextActionType = 'sms';
    metadata = {
      promised_date: extractedData.callback_date,
      source_call_id: callId,
    };
  } else if (['no_answer', 'voicemail', 'busy'].includes(outcome)) {
    sequenceType = 'no_answer';
    maxSteps = 7;
    // SMS immédiat (dans 2 minutes)
    nextActionAt = new Date();
    nextActionAt.setMinutes(nextActionAt.getMinutes() + 2);
    nextActionType = 'sms';
    metadata = { source_call_id: callId };
  } else {
    sequenceType = 'nurturing';
    maxSteps = 3;
    // Premier contact dans 7 jours
    nextActionAt = new Date();
    nextActionAt.setDate(nextActionAt.getDate() + 7);
    nextActionType = 'email';
    metadata = { source_call_id: callId };
  }

  // Vérifier qu'il n'y a pas déjà une séquence active pour ce lead
  const { data: existing } = await supabase
    .from('follow_up_sequences')
    .select('id')
    .eq('lead_id', leadId)
    .eq('status', 'active')
    .limit(1);

  if (existing && existing.length > 0) {
    // Mettre à jour la séquence existante plutôt qu'en créer une nouvelle
    await supabase
      .from('follow_up_sequences')
      .update({
        sequence_type: sequenceType,
        current_step: 0,
        max_steps: maxSteps,
        next_action_at: nextActionAt.toISOString(),
        next_action_type: nextActionType,
        metadata,
      })
      .eq('id', existing[0].id);

    logger.info({ leadId, sequenceId: existing[0].id, sequenceType }, 'Follow-up sequence updated');
    return;
  }

  // Récupérer le client_id du lead
  const { data: lead } = await supabase
    .from('leads')
    .select('client_id')
    .eq('id', leadId)
    .single();

  if (!lead) return;

  const { error } = await supabase.from('follow_up_sequences').insert({
    lead_id: leadId,
    client_id: lead.client_id,
    sequence_type: sequenceType,
    max_steps: maxSteps,
    next_action_at: nextActionAt.toISOString(),
    next_action_type: nextActionType,
    metadata,
  });

  if (error) {
    logger.error({ leadId, error }, 'Failed to create follow-up sequence');
  } else {
    logger.info({ leadId, sequenceType, nextActionAt }, 'Follow-up sequence created');
  }
}
