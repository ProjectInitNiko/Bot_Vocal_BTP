/**
 * Seed script — Créer le client Kars & Associés dans Supabase
 * Usage: npx tsx scripts/seed-client.ts
 */
import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = process.env.SUPABASE_URL!;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!;

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

async function seedKars() {
  const { data, error } = await supabase.from('clients').upsert({
    slug: 'kars',
    name: 'SARL Kars et Associés',
    business_context: {
      sector: 'BTP',
      specialty: 'Maçonnerie générale, ravalement de façade, ITE, aménagements extérieurs',
      location: "L'Argentière-la-Bessée, Hautes-Alpes (05)",
      zone_geo: 'Tout le département 05',
      founded: 1999,
      experience_years: 25,
      certifications: ['Qualibat', 'RGE Qualibat'],
      website: 'https://kars-travaux-facades-05.fr/',
      contact_phone: '06 24 20 32 51',
      contact_email: 'sarlkarsetassocies@orange.fr',
      owner_name: 'Okan',
      services: [
        { name: 'Ravalement de façade', priority: 'principale', marge: '70%' },
        { name: 'ITE (Isolation Thermique par l\'Extérieur)', priority: 'secondaire', marge: 'bonne' },
        { name: 'Maçonnerie générale', priority: 'secondaire', marge: 'standard' },
        { name: 'Aménagements extérieurs', priority: 'tertiaire', marge: 'standard' },
      ],
      horaires: {
        lundi_vendredi: '8h-18h',
        samedi: 'sur RDV uniquement',
        dimanche: 'fermé',
      },
      panier_moyen: '30000-70000€',
      contraintes: [
        'Full jusqu\'à sept-oct 2026 — qualifier dur',
        'Ne veut pas plus de clients — veut mieux gérer',
        'Prioriser ravalement et ITE (marge élevée)',
        'Refuser poliment les petits travaux et hors-zone 05',
      ],
    },
    voice_name: 'Charon',
    phone_from: '', // TODO: numéro Twilio outbound à acheter
    phone_inbound: '', // TODO: numéro Twilio inbound à acheter
    calendar_id: '', // TODO: Google Calendar ID Kars
    notification_channels: {
      // TODO: configurer les canaux de notification
    },
    active: true,
  }, { onConflict: 'slug' });

  if (error) {
    console.error('Erreur seed Kars:', error);
    process.exit(1);
  }

  console.log('Client Kars créé/mis à jour:', data);
}

seedKars();
