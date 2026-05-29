/**
 * Handler de début de session vocale.
 *
 * Responsabilités :
 * 1. Charger le client et le lead depuis Supabase (via room metadata)
 * 2. Charger l'historique des appels si c'est une relance
 * 3. Construire le system prompt dynamique
 * 4. Créer l'entrée call dans Supabase
 * 5. Vérifier la blacklist
 */

import { supabase } from '../../services/supabase.js';
import { buildSystemPrompt, type PromptContext } from '../prompt-builder.js';
import { logger } from '../../lib/logger.js';

interface RoomMetadata {
  clientId: string;
  leadId?: string;
  direction: 'inbound' | 'outbound';
}

export async function handleSessionStart(roomName: string, metadata: RoomMetadata) {
  const { clientId, leadId, direction } = metadata;

  // 1. Charger le client
  const { data: client, error: clientError } = await supabase
    .from('clients')
    .select('*')
    .eq('id', clientId)
    .single();

  if (clientError || !client) {
    logger.error({ clientId, error: clientError }, 'Client not found');
    throw new Error(`Client ${clientId} not found`);
  }

  // 2. Charger le lead (si disponible)
  let lead = null;
  if (leadId) {
    const { data } = await supabase
      .from('leads')
      .select('*')
      .eq('id', leadId)
      .single();
    lead = data;
  }

  // 3. Vérifier blacklist
  if (lead?.phone) {
    const { data: blacklisted } = await supabase.rpc('is_blacklisted', {
      phone_number: lead.phone,
    });
    if (blacklisted) {
      logger.warn({ phone: lead.phone, leadId }, 'Phone is blacklisted, aborting');
      return null;
    }
  }

  // 4. Charger l'historique des appels
  let callHistory: PromptContext['callHistory'] = [];
  if (leadId) {
    const { data: previousCalls } = await supabase
      .from('calls')
      .select('started_at, direction, outcome, extracted_data, transcript')
      .eq('lead_id', leadId)
      .order('started_at', { ascending: true })
      .limit(5);

    if (previousCalls && previousCalls.length > 0) {
      callHistory = previousCalls.map((call) => ({
        date: new Date(call.started_at).toLocaleDateString('fr-FR', {
          day: 'numeric',
          month: 'long',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        }),
        direction: call.direction,
        outcome: call.outcome || 'inconnu',
        summary: summarizeCall(call),
        extracted_data: call.extracted_data || {},
      }));
    }
  }

  // 5. Construire le prompt
  const promptContext: PromptContext = {
    client: {
      name: client.name,
      business_context: client.business_context,
      system_prompt_base: client.system_prompt_base,
    },
    lead: lead ? {
      full_name: lead.full_name,
      phone: lead.phone,
      project_type: lead.project_type,
      project_description: lead.project_description,
      budget_range: lead.budget_range,
      timeline: lead.timeline,
      location: lead.location,
      source: lead.source,
    } : null,
    direction,
    callHistory,
  };

  const systemPrompt = buildSystemPrompt(promptContext);

  // 6. Créer l'entrée call
  const { data: call, error: callError } = await supabase
    .from('calls')
    .insert({
      lead_id: leadId || null,
      client_id: clientId,
      direction,
      livekit_room_name: roomName,
      started_at: new Date().toISOString(),
    })
    .select()
    .single();

  if (callError) {
    logger.error({ error: callError }, 'Failed to create call record');
  }

  // 7. Mettre à jour le status du lead
  if (leadId && lead?.status === 'new') {
    await supabase
      .from('leads')
      .update({
        status: 'calling',
        first_contact_at: lead.first_contact_at || new Date().toISOString(),
      })
      .eq('id', leadId);
  }

  logger.info({
    clientId,
    leadId,
    callId: call?.id,
    direction,
    historyLength: callHistory.length,
  }, 'Session started');

  return {
    systemPrompt,
    callId: call?.id,
    client,
    lead,
  };
}

function summarizeCall(call: {
  outcome: string | null;
  extracted_data: Record<string, unknown> | null;
  transcript: unknown;
}): string {
  const parts: string[] = [];

  if (call.outcome) {
    parts.push(`Issue : ${call.outcome}`);
  }

  const data = call.extracted_data || {};
  if (data.project_type) parts.push(`Projet : ${data.project_type}`);
  if (data.budget_range) parts.push(`Budget : ${data.budget_range}`);
  if (data.timeline) parts.push(`Délai : ${data.timeline}`);
  if (data.objections) parts.push(`Objections : ${data.objections}`);
  if (data.callback_date) parts.push(`Rappel convenu : ${data.callback_date}`);

  return parts.join('. ') || 'Pas de détails disponibles.';
}
