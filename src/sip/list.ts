/**
 * Liste la configuration SIP LiveKit actuelle.
 * Usage: npx tsx src/sip/list.ts
 */

import { SipClient } from 'livekit-server-sdk';

const LIVEKIT_URL = process.env.LIVEKIT_URL;
const API_KEY = process.env.LIVEKIT_API_KEY;
const API_SECRET = process.env.LIVEKIT_API_SECRET;

if (!LIVEKIT_URL || !API_KEY || !API_SECRET) {
  console.error('Variables manquantes : LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET');
  process.exit(1);
}

const apiUrl = LIVEKIT_URL.replace('wss://', 'https://');

async function list() {
  const sip = new SipClient(apiUrl, API_KEY!, API_SECRET!);

  console.log('=== SIP Inbound Trunks ===');
  const trunks = await sip.listSipInboundTrunk();
  if (trunks.length === 0) {
    console.log('  (aucun)');
  }
  for (const t of trunks) {
    console.log(`  ${t.sipTrunkId} — ${t.name} — numeros: ${t.numbers?.join(', ')}`);
  }

  console.log('\n=== SIP Dispatch Rules ===');
  const rules = await sip.listSipDispatchRule();
  if (rules.length === 0) {
    console.log('  (aucune)');
  }
  for (const r of rules) {
    console.log(`  ${r.sipDispatchRuleId} — ${r.name} — trunks: ${r.trunkIds?.join(', ')}`);
  }
}

list().catch((err) => {
  console.error('Erreur:', err.message || err);
  process.exit(1);
});
