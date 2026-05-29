# Bras Droit Voice

Agent vocal IA pour les entreprises du BTP : appels entrants et sortants, qualification de prospects, prise de rendez-vous et séquences de relance automatiques.

Le cerveau de l'agent est **Gemini 3.1 Flash Live** (voix `Charon`), branché à la téléphonie via **Twilio** et **LiveKit**. Gemini gère nativement la détection de parole (VAD), le tour de parole, la transcription et la génération vocale ; une couche maison ajoute le greeting instantané, le filtrage du bruit et l'humanisation.

---

## Stack

| Brique | Rôle |
| --- | --- |
| **Gemini 3.1 Flash Live** (`Charon`) | Cerveau : écoute, comprend, répond en voix native, gère VAD + transcription |
| **LiveKit Agents** | Infrastructure audio temps réel (room, pipeline, transcriptions) |
| **Twilio** | Téléphonie (trunk SIP entrant/sortant) |
| **Supabase** | Base de données : clients, leads, appels, séquences de relance, blacklist |
| **Anthropic Claude** | Consultation d'expert sur questions techniques pointues |
| **Google Calendar** | Prise de rendez-vous |
| **Resend / Meta** | Email de relance / réception des leads Facebook Ads (optionnel) |

---

## Pipeline

```
Appel entrant/sortant
        │
     Twilio (SIP)
        │
   LiveKit Room  ←─ greeting pré-enregistré (voix Charon, instantané)
        │           noise gate (filtre bruit de fond)
        │           ambiance bureau + bruit de clavier (humanisation)
        ▼
Gemini 3.1 Flash Live  ── VAD · turn detection · transcription · réponse vocale
        │
   Audio de retour ─→ caller
```

---

## Structure du projet

```
bras-droit-voice/
├── src/
│   ├── agent/
│   │   ├── index.ts             # Worker LiveKit — point d'entrée de l'agent vocal
│   │   ├── prompt-builder.ts    # Construction du system prompt (dynamique + statique)
│   │   ├── echo-canceller.ts    # Annulation d'écho custom (cross-corrélation)
│   │   ├── noise-gate.ts        # Noise gate (atténue le bruit de fond)
│   │   └── handlers/
│   │       ├── session-start.ts # Charge client/lead/historique → construit le prompt → crée l'appel
│   │       └── session-end.ts   # Sauve transcript + coûts, met à jour le lead, crée la relance
│   ├── services/
│   │   ├── supabase.ts          # Client Supabase
│   │   ├── twilio.ts            # SMS / téléphonie
│   │   ├── ghl.ts               # Intégration GoHighLevel
│   │   └── claude.ts            # Consultation expert (Anthropic)
│   ├── sip/
│   │   ├── setup.ts             # Création du trunk + règle de dispatch SIP
│   │   └── list.ts              # Liste les trunks / règles existants
│   ├── scripts/generate-greeting.ts  # Génère prompts/greeting.pcm
│   ├── config/env.ts            # Validation des variables d'env (zod)
│   └── lib/logger.ts            # Logger (pino)
├── prompts/
│   ├── kars-base-prompt.md      # Persona + gestion d'objections (client Kars et Associés)
│   ├── greeting.pcm             # Greeting pré-enregistré (voix Charon)
│   ├── follow-up-contexts.md    # Contextes des séquences de relance
│   └── post-call-analyzer.md    # Prompt d'analyse post-appel
├── scripts/
│   ├── init-db.sql              # Schéma Supabase
│   ├── seed-client.ts           # Seed d'un client de test
│   ├── sip-trunk-inbound.json   # Config trunk entrant
│   └── sip-dispatch-rule.json   # Config règle de dispatch
├── Dockerfile / docker-compose.yml
├── .env.example
└── package.json
```

---

## Démarrage

### Prérequis
- Node.js >= 22
- Comptes : Gemini (API), LiveKit, Twilio, Supabase
- Un service account Google (pour Google Calendar)

### Installation

```bash
npm install
cp .env.example .env   # puis remplir les clés (voir ci-dessous)
```

### Base de données

```bash
# Exécuter le schéma dans le projet Supabase
psql "$SUPABASE_URL" -f scripts/init-db.sql   # ou via l'éditeur SQL Supabase

# Seed d'un client de test (Kars et Associés)
npx tsx scripts/seed-client.ts
```

### Téléphonie (SIP)

```bash
npm run sip:setup   # crée le trunk + la règle de dispatch
npm run sip:list    # vérifie ce qui est configuré
```

### Greeting (optionnel)

```bash
npx tsx src/scripts/generate-greeting.ts   # régénère prompts/greeting.pcm avec la voix Charon
```

### Lancer

```bash
npm run dev       # worker agent vocal (LiveKit)
```

En production : `npm run build` puis `npm run start`.

---

## Variables d'environnement

| Variable | Requis | Description |
| --- | --- | --- |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | oui | Base de données |
| `GEMINI_API_KEY` | oui | Cerveau de l'agent |
| `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | oui | Infra audio temps réel |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER` | oui | Téléphonie |
| `ANTHROPIC_API_KEY` | oui | Consultation expert (Claude) |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | oui | Google Calendar (prise de RDV) |
| `META_APP_ID`, `META_APP_SECRET`, `META_ACCESS_TOKEN`, `META_VERIFY_TOKEN` | non | Webhooks leads Facebook Ads |
| `RESEND_API_KEY` | non | Emails de relance |
| `API_URL`, `API_PORT`, `NODE_ENV`, `LOG_LEVEL` | non | Configuration de l'app |

Voir `.env.example` pour le gabarit complet.

---

## Scripts npm

| Script | Action |
| --- | --- |
| `dev` | Worker agent vocal (hot reload) |
| `sip:setup` / `sip:list` | Configuration / inspection SIP |
| `build` | Compile TypeScript → `dist/` |
| `start` | Lancement en production |
| `lint` | ESLint |
| `typecheck` | Vérification des types |

---

## Client de référence

**Kars et Associés** (Hautes-Alpes, 05) — maçonnerie générale, ravalement de façade, ITE et aménagements extérieurs. Persona de l'agent et gestion d'objections dans `prompts/kars-base-prompt.md` ; contexte business dans la table `clients` de Supabase.
