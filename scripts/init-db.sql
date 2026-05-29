-- =============================================================
-- Bras Droit Voice — Schema Supabase
-- Exécuter dans le SQL Editor de Supabase
-- =============================================================

-- Extension pour RAG (pgvector)
CREATE EXTENSION IF NOT EXISTS vector;

-- =============================================================
-- CLIENTS (mes clients Bras Droit IA, ex: Kars)
-- =============================================================
CREATE TABLE clients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL, -- identifiant court (ex: 'kars')
  business_context JSONB NOT NULL DEFAULT '{}',
  -- business_context contient :
  --   sector, services[], zone_geo, horaires, certifications[],
  --   panier_moyen, marge_moyenne, contraintes[]
  system_prompt_base TEXT, -- prompt custom de l'agent vocal
  voice_name TEXT DEFAULT 'Charon',
  phone_from TEXT, -- numéro Twilio émetteur (outbound)
  phone_inbound TEXT, -- numéro Twilio entrant (inbound)
  calendar_id TEXT, -- Google Calendar ID pour booking
  notification_channels JSONB DEFAULT '{}',
  -- notification_channels : { slack_webhook, email, telegram_chat_id }
  active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- =============================================================
-- LEADS (toutes sources confondues)
-- =============================================================
CREATE TABLE leads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN (
    'facebook_ads', 'google_ads', 'website', 'inbound_call', 'referral', 'manual'
  )),
  source_id TEXT, -- ID externe (Meta lead ID, etc.)
  full_name TEXT,
  phone TEXT,
  email TEXT,
  raw_payload JSONB, -- payload brut du webhook
  enriched_data JSONB DEFAULT '{}',
  -- Champs extraits dynamiquement par l'agent
  project_type TEXT, -- ravalement, ITE, maçonnerie, etc.
  project_description TEXT,
  budget_range TEXT,
  timeline TEXT,
  location TEXT, -- ville/commune du prospect
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN (
    'new', 'calling', 'contacted', 'qualified', 'booked',
    'converted', 'refused', 'blacklisted', 'dead'
  )),
  qualification_score INT CHECK (qualification_score BETWEEN 0 AND 100),
  first_contact_at TIMESTAMPTZ,
  last_contact_at TIMESTAMPTZ,
  booked_at TIMESTAMPTZ,
  converted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Anti-doublon sur téléphone par client
CREATE UNIQUE INDEX idx_leads_phone_client ON leads(client_id, phone)
  WHERE phone IS NOT NULL;

-- =============================================================
-- CALLS (conversations vocales — 1 lead peut avoir N calls)
-- =============================================================
CREATE TABLE calls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('outbound', 'inbound')),
  twilio_call_sid TEXT,
  livekit_room_name TEXT,
  started_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  duration_seconds INT,
  -- Transcript structuré
  transcript JSONB DEFAULT '[]',
  -- [{role: 'agent'|'user', text: string, timestamp_ms: number}, ...]
  outcome TEXT CHECK (outcome IN (
    'booked', 'callback', 'qualified', 'refused',
    'no_answer', 'voicemail', 'busy', 'error', 'transferred'
  )),
  qualification_score INT CHECK (qualification_score BETWEEN 0 AND 100),
  -- Données extraites pendant l'appel
  extracted_data JSONB DEFAULT '{}',
  -- Tools appelés pendant l'appel
  tools_called JSONB DEFAULT '[]',
  -- Coûts ventilés
  cost_breakdown JSONB DEFAULT '{}',
  -- { twilio: 0.05, livekit: 0.02, gemini: 0.35, claude: 0.03 }
  follow_up_created BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- =============================================================
-- CALL ANALYSES (analyse post-call par Claude Opus)
-- =============================================================
CREATE TABLE call_analyses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  call_id UUID NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
  sentiment TEXT, -- positive, neutral, negative, mixed
  engagement_level TEXT, -- high, medium, low
  main_objections JSONB DEFAULT '[]', -- ["prix trop élevé", "pas maintenant"]
  what_worked JSONB DEFAULT '[]', -- ["référence aux certifications", "ton empathique"]
  improvements JSONB DEFAULT '[]', -- ["trop direct sur le prix", "manque de questions ouvertes"]
  next_actions JSONB DEFAULT '[]', -- ["rappeler mercredi 14h", "envoyer devis par email"]
  prompt_suggestions JSONB DEFAULT '[]', -- suggestions d'amélioration du system prompt
  key_quotes JSONB DEFAULT '[]', -- citations importantes du prospect
  full_analysis TEXT, -- analyse complète en texte
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- =============================================================
-- FOLLOW-UP SEQUENCES (séquences de relance)
-- =============================================================
CREATE TABLE follow_up_sequences (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  sequence_type TEXT NOT NULL CHECK (sequence_type IN (
    'no_answer', 'callback_promised', 'noshow',
    'nurturing', 'reactivation'
  )),
  current_step INT DEFAULT 0,
  max_steps INT NOT NULL,
  next_action_at TIMESTAMPTZ,
  next_action_type TEXT CHECK (next_action_type IN (
    'call', 'sms', 'email', 'whatsapp'
  )),
  -- Données spécifiques à la séquence
  metadata JSONB DEFAULT '{}',
  -- Pour callback_promised : { promised_date, promised_time }
  -- Pour nurturing : { reactivation_date, reason }
  -- Pour noshow : { appointment_date, appointment_time }
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN (
    'active', 'paused', 'completed', 'stopped', 'converted'
  )),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- =============================================================
-- FOLLOW-UP ACTIONS (actions exécutées dans une séquence)
-- =============================================================
CREATE TABLE follow_up_actions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sequence_id UUID NOT NULL REFERENCES follow_up_sequences(id) ON DELETE CASCADE,
  lead_id UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  step_number INT NOT NULL,
  action_type TEXT NOT NULL CHECK (action_type IN (
    'call', 'sms', 'email', 'whatsapp'
  )),
  scheduled_at TIMESTAMPTZ NOT NULL,
  executed_at TIMESTAMPTZ,
  outcome TEXT, -- sent, delivered, answered, no_answer, bounced, error
  details JSONB DEFAULT '{}',
  -- Pour SMS : { body, twilio_sid }
  -- Pour email : { subject, resend_id }
  -- Pour call : { call_id (FK logique vers calls) }
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- =============================================================
-- DOCUMENTS (RAG — knowledge base par client)
-- =============================================================
CREATE TABLE documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  embedding VECTOR(768), -- Gemini text-embedding-004 = 768 dimensions
  doc_type TEXT DEFAULT 'general', -- process, faq, catalogue, cgv, certification
  metadata JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- =============================================================
-- APPOINTMENTS (RDV bookés — dénormalisé pour le dashboard)
-- =============================================================
CREATE TABLE appointments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  call_id UUID REFERENCES calls(id),
  google_event_id TEXT,
  scheduled_at TIMESTAMPTZ NOT NULL,
  duration_minutes INT DEFAULT 60,
  location TEXT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN (
    'confirmed', 'reminded', 'completed', 'noshow', 'cancelled', 'rescheduled'
  )),
  reminder_sent BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- =============================================================
-- BLACKLIST (numéros à ne plus contacter)
-- =============================================================
CREATE TABLE blacklist (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone TEXT NOT NULL,
  reason TEXT, -- 'stop_sms', 'verbal_refusal', 'manual'
  source_call_id UUID REFERENCES calls(id),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX idx_blacklist_phone ON blacklist(phone);

-- =============================================================
-- FUNCTIONS
-- =============================================================

-- Recherche de similarité pour RAG
CREATE OR REPLACE FUNCTION match_documents(
  query_embedding VECTOR(768),
  client_id_filter UUID,
  match_threshold FLOAT DEFAULT 0.7,
  match_count INT DEFAULT 3
)
RETURNS TABLE (
  id UUID,
  title TEXT,
  content TEXT,
  doc_type TEXT,
  similarity FLOAT
)
LANGUAGE plpgsql
AS $$
BEGIN
  RETURN QUERY
  SELECT
    d.id,
    d.title,
    d.content,
    d.doc_type,
    1 - (d.embedding <=> query_embedding) AS similarity
  FROM documents d
  WHERE d.client_id = client_id_filter
    AND d.embedding IS NOT NULL
    AND 1 - (d.embedding <=> query_embedding) > match_threshold
  ORDER BY d.embedding <=> query_embedding
  LIMIT match_count;
END;
$$;

-- Récupérer les séquences de relance à exécuter maintenant
CREATE OR REPLACE FUNCTION get_pending_followups(batch_size INT DEFAULT 50)
RETURNS TABLE (
  sequence_id UUID,
  lead_id UUID,
  client_id UUID,
  sequence_type TEXT,
  current_step INT,
  next_action_type TEXT,
  lead_phone TEXT,
  lead_name TEXT,
  lead_email TEXT,
  metadata JSONB
)
LANGUAGE plpgsql
AS $$
BEGIN
  RETURN QUERY
  SELECT
    fs.id AS sequence_id,
    fs.lead_id,
    fs.client_id,
    fs.sequence_type,
    fs.current_step,
    fs.next_action_type,
    l.phone AS lead_phone,
    l.full_name AS lead_name,
    l.email AS lead_email,
    fs.metadata
  FROM follow_up_sequences fs
  JOIN leads l ON l.id = fs.lead_id
  LEFT JOIN blacklist bl ON bl.phone = l.phone
  WHERE fs.status = 'active'
    AND fs.next_action_at <= NOW()
    AND bl.id IS NULL -- pas dans la blacklist
    AND l.status NOT IN ('blacklisted', 'converted', 'dead')
  ORDER BY fs.next_action_at ASC
  LIMIT batch_size;
END;
$$;

-- Vérifier si un numéro est dans la blacklist
CREATE OR REPLACE FUNCTION is_blacklisted(phone_number TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
AS $$
BEGIN
  RETURN EXISTS (SELECT 1 FROM blacklist WHERE phone = phone_number);
END;
$$;

-- Mettre à jour updated_at automatiquement
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

-- Triggers updated_at
CREATE TRIGGER trg_clients_updated_at BEFORE UPDATE ON clients
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();
CREATE TRIGGER trg_leads_updated_at BEFORE UPDATE ON leads
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();
CREATE TRIGGER trg_followup_sequences_updated_at BEFORE UPDATE ON follow_up_sequences
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();
CREATE TRIGGER trg_appointments_updated_at BEFORE UPDATE ON appointments
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();
CREATE TRIGGER trg_documents_updated_at BEFORE UPDATE ON documents
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- =============================================================
-- INDEX pour performance
-- =============================================================
CREATE INDEX idx_leads_client_status ON leads(client_id, status);
CREATE INDEX idx_leads_created ON leads(created_at DESC);
CREATE INDEX idx_calls_lead ON calls(lead_id);
CREATE INDEX idx_calls_client_date ON calls(client_id, started_at DESC);
CREATE INDEX idx_followup_pending ON follow_up_sequences(next_action_at)
  WHERE status = 'active';
CREATE INDEX idx_followup_lead ON follow_up_sequences(lead_id);
CREATE INDEX idx_appointments_scheduled ON appointments(scheduled_at)
  WHERE status IN ('confirmed', 'reminded');
CREATE INDEX idx_appointments_lead ON appointments(lead_id);
CREATE INDEX idx_documents_embedding ON documents
  USING ivfflat (embedding vector_cosine_ops) WITH (lists = 100);
CREATE INDEX idx_documents_client ON documents(client_id);
CREATE INDEX idx_call_analyses_call ON call_analyses(call_id);

-- =============================================================
-- ROW LEVEL SECURITY (basique — service role bypass)
-- =============================================================
ALTER TABLE clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE call_analyses ENABLE ROW LEVEL SECURITY;
ALTER TABLE follow_up_sequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE follow_up_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE appointments ENABLE ROW LEVEL SECURITY;
ALTER TABLE blacklist ENABLE ROW LEVEL SECURITY;

-- Policy : service_role a accès total (le backend utilise service_role)
-- Les policies par client seront ajoutées quand on aura un dashboard multi-tenant
