/**
 * GoHighLevel API Client
 * Gère les interactions avec GHL : calendrier, contacts, opportunités
 */

const GHL_BASE_URL = 'https://rest.gohighlevel.com/v1';

interface GHLConfig {
  apiKey: string;
  locationId: string;
  calendarId: string;
}

function getConfig(): GHLConfig {
  return {
    apiKey: process.env.GHL_API_KEY || '',
    locationId: process.env.GHL_LOCATION_ID || '',
    calendarId: process.env.GHL_CALENDAR_ID || '',
  };
}

function headers() {
  return {
    Authorization: `Bearer ${getConfig().apiKey}`,
    'Content-Type': 'application/json',
  };
}

/**
 * Récupérer les créneaux disponibles
 * Note : l'API v1 GHL ne supporte pas les free slots pour les calendriers "service".
 * On utilise des créneaux standards en attendant la migration vers l'API v2 OAuth.
 */
export function getStandardSlots(date: string): string[] {
  const d = new Date(date);
  const day = d.getDay();

  // Pas de RDV le dimanche
  if (day === 0) return [];

  // Samedi : uniquement sur RDV (2 créneaux)
  if (day === 6) {
    return ['09:00', '14:00'];
  }

  // Lundi-vendredi : créneaux standards
  return ['09:00', '10:00', '11:00', '14:00', '15:00', '16:00', '17:00'];
}

/**
 * Créer un RDV dans le calendrier GHL
 */
export async function bookAppointment(params: {
  contactId: string;
  startTime: string; // ISO 8601
  endTime?: string;
  title?: string;
  notes?: string;
}): Promise<{ success: boolean; appointmentId?: string; error?: string }> {
  const config = getConfig();

  const endTime = params.endTime || new Date(
    new Date(params.startTime).getTime() + 60 * 60 * 1000 // 1h par défaut
  ).toISOString();

  const body = {
    calendarId: config.calendarId,
    contactId: params.contactId,
    startTime: params.startTime,
    endTime,
    title: params.title || 'RDV Visite chantier',
    appointmentStatus: 'confirmed',
    notes: params.notes || '',
  };

  const res = await fetch(`${GHL_BASE_URL}/appointments/`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errBody = await res.text();
    console.error(`[ghl] Failed to book: ${res.status} ${errBody}`);
    return { success: false, error: errBody };
  }

  const data = await res.json() as any;
  console.log(`[ghl] Appointment booked: ${data.id}`);
  return { success: true, appointmentId: data.id };
}

/**
 * Créer ou trouver un contact dans GHL
 */
export async function findOrCreateContact(params: {
  phone: string;
  name?: string;
  email?: string;
  source?: string;
}): Promise<{ contactId: string; isNew: boolean }> {
  const config = getConfig();

  // Chercher par téléphone d'abord
  const searchUrl = `${GHL_BASE_URL}/contacts/lookup?phone=${encodeURIComponent(params.phone)}`;
  const searchRes = await fetch(searchUrl, { headers: headers() });

  if (searchRes.ok) {
    const searchData = await searchRes.json() as any;
    if (searchData.contacts && searchData.contacts.length > 0) {
      return { contactId: searchData.contacts[0].id, isNew: false };
    }
  }

  // Créer un nouveau contact
  const createRes = await fetch(`${GHL_BASE_URL}/contacts/`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({
      locationId: config.locationId,
      phone: params.phone,
      name: params.name || '',
      email: params.email || '',
      source: params.source || 'Voice Agent',
      tags: ['voice-agent', 'auto-qualified'],
    }),
  });

  if (!createRes.ok) {
    const errBody = await createRes.text();
    throw new Error(`Failed to create contact: ${errBody}`);
  }

  const createData = await createRes.json() as any;
  console.log(`[ghl] Contact created: ${createData.contact.id}`);
  return { contactId: createData.contact.id, isNew: true };
}

/**
 * Formater les créneaux pour une présentation vocale
 */
export function formatSlotsForVoice(slots: string[]): string {
  if (slots.length === 0) return 'Aucun créneau disponible pour cette date.';

  const formatted = slots.slice(0, 3);
  if (formatted.length === 1) return `Le créneau disponible est à ${formatted[0]}.`;
  const last = formatted.pop();
  return `Les créneaux disponibles sont ${formatted.join(', ')} ou ${last}.`;
}
