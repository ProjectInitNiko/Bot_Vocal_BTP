/**
 * Setup LiveKit SIP Trunk + Dispatch Rules
 *
 * Script one-shot : configure LiveKit pour recevoir les appels Twilio
 * via SIP au lieu du WebSocket bridge.
 *
 * Usage:
 *   npx tsx src/sip/setup.ts
 *
 * Apres execution :
 *   1. Creer un Elastic SIP Trunk dans Twilio
 *   2. Ajouter l'Origination URI affichee par ce script
 *   3. Assigner le SIP trunk au numero Twilio
 */

import { SipClient } from 'livekit-server-sdk';

const LIVEKIT_URL = process.env.LIVEKIT_URL;
const API_KEY = process.env.LIVEKIT_API_KEY;
const API_SECRET = process.env.LIVEKIT_API_SECRET;
const TWILIO_PHONE_NUMBER = process.env.TWILIO_PHONE_NUMBER;

if (!LIVEKIT_URL || !API_KEY || !API_SECRET) {
  console.error('Variables manquantes : LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET');
  process.exit(1);
}

if (!TWILIO_PHONE_NUMBER) {
  console.error('Variable manquante : TWILIO_PHONE_NUMBER (ex: +33939241480)');
  process.exit(1);
}

// SipClient attend une URL https://, pas wss://
const apiUrl = LIVEKIT_URL.replace('wss://', 'https://');
const sipDomain = LIVEKIT_URL.replace('wss://', '');

async function setup() {
  const sip = new SipClient(apiUrl, API_KEY!, API_SECRET!);

  // Lister les trunks existants pour eviter les doublons
  const existingTrunks = await sip.listSipInboundTrunk();
  const alreadyExists = existingTrunks.find(
    (t) => t.numbers?.includes(TWILIO_PHONE_NUMBER!),
  );

  let trunkId: string;

  if (alreadyExists) {
    trunkId = alreadyExists.sipTrunkId;
    console.log(`[sip] Trunk existant trouve : ${trunkId}`);
  } else {
    const trunk = await sip.createSipInboundTrunk(
      'Twilio Inbound - Kars',
      [TWILIO_PHONE_NUMBER!],
      {
        // Pas de restriction IP pour l'instant (Twilio envoie depuis beaucoup d'IPs)
        // En production, ajouter les ranges IP Twilio
      },
    );
    trunkId = trunk.sipTrunkId;
    console.log(`[sip] Trunk cree : ${trunkId}`);
  }

  // Lister les dispatch rules existantes
  const existingRules = await sip.listSipDispatchRule();
  const ruleExists = existingRules.find(
    (r) => r.trunkIds?.includes(trunkId),
  );

  if (ruleExists) {
    console.log(`[sip] Dispatch rule existante : ${ruleExists.sipDispatchRuleId}`);
  } else {
    const rule = await sip.createSipDispatchRule(
      { type: 'individual', roomPrefix: 'call-' },
      {
        trunkIds: [trunkId],
        name: 'Route appels vers agent vocal',
      },
    );
    console.log(`[sip] Dispatch rule creee : ${rule.sipDispatchRuleId}`);
  }

  console.log('\n========================================');
  console.log('  CONFIGURATION TWILIO REQUISE');
  console.log('========================================\n');
  console.log('1. Dans Twilio Console > Elastic SIP Trunking > Trunks :');
  console.log('   - Creer un nouveau trunk "LiveKit Voice"');
  console.log(`   - Origination URI : sip:${sipDomain}:5061;transport=tls`);
  console.log('   - (Alternative non-TLS : sip:' + sipDomain + ':5060;transport=udp)');
  console.log('');
  console.log('2. Dans Twilio Console > Phone Numbers :');
  console.log(`   - Selectionner le numero ${TWILIO_PHONE_NUMBER}`);
  console.log('   - Voice Configuration > Configure with : SIP Trunk');
  console.log('   - Selectionner le trunk "LiveKit Voice"');
  console.log('');
  console.log('3. Verifier que l\'agent tourne :');
  console.log('   npx tsx src/agent/index.ts dev');
  console.log('');
  console.log('4. Tester en appelant le numero !');
  console.log('========================================\n');
}

setup().catch((err) => {
  console.error('[sip] Erreur:', err.message || err);
  process.exit(1);
});
