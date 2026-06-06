/**
 * Bras Droit Voice — Agent vocal LiveKit + Gemini 3.1 Flash Live
 *
 * Pipeline :
 *   Twilio SIP → LiveKit Room → Gemini Live 3.1 (Charon)
 *
 * Architecture HYBRIDE (04/06) :
 *  - VAD serveur Gemini = tours de parole + reponses (comme avant — le mode
 *    tout-local est impossible sur 3.1 : generateReply non supporte → bot
 *    muet, appel n°14)
 *  - VAD Silero LOCAL = barge-in temps reel uniquement. Le VAD serveur de 3.1
 *    n'emet ses signaux qu'en fin de tour → impossible de couper le bot
 *    pendant qu'il parle (appel n°13). Le Silero met a jour userState en
 *    temps reel → on coupe le playout nous-memes (session.interrupt()).
 *
 * Usage:
 *   npx tsx src/agent/index.ts dev
 *   node dist/agent/index.js start
 */

import { readFileSync, appendFileSync, mkdirSync } from 'fs';
import { join } from 'path';
import { cli, type JobContext, type JobProcess, voice, ServerOptions, defineAgent } from '@livekit/agents';
import { beta as google } from '@livekit/agents-plugin-google';
import { VAD } from '@livekit/agents-plugin-silero';
import { AudioSource, AudioFrame, LocalAudioTrack, TrackPublishOptions, TrackSource } from '@livekit/rtc-node';
import { StartSensitivity, EndSensitivity } from '@google/genai';
import { buildStaticKarsPrompt } from './prompt-builder.js';
import { NoiseGateProcessor } from './noise-gate.js';
import { NoiseCancellation, BackgroundVoiceCancellation, TelephonyBackgroundVoiceCancellation } from '@livekit/noise-cancellation-node';
void BackgroundVoiceCancellation; void TelephonyBackgroundVoiceCancellation; // variantes gardées sous la main pour A/B

const SAMPLE_RATE = 24000;
const FRAME_SAMPLES = 480;

// Charger le greeting pre-enregistre (meme voix Charon)
function loadGreeting(): Int16Array | null {
  try {
    const buf = readFileSync('prompts/greeting.pcm');
    const audio = new Int16Array(buf.buffer, buf.byteOffset, buf.byteLength / 2);
    console.info(`[agent] Greeting loaded: ${audio.length} samples (${(audio.length / SAMPLE_RATE).toFixed(1)}s)`);
    return audio;
  } catch {
    return null;
  }
}

// isCut : sondé à chaque frame (20 ms) — permet le barge-in PENDANT le greeting
// (l'appelant parle → on arrête de pousser ; le buffer déjà queué est vidé par
// clearQueue() côté handler). Sans ça, la boucle continuerait de re-remplir la
// queue après un clearQueue et le greeting reprendrait.
async function playGreetingOnTrack(
  source: AudioSource,
  audio: Int16Array,
  isCut: () => boolean = () => false,
): Promise<void> {
  for (let offset = 0; offset < audio.length; offset += FRAME_SAMPLES) {
    if (isCut()) break;
    const end = Math.min(offset + FRAME_SAMPLES, audio.length);
    const data = audio.slice(offset, end);
    await source.captureFrame(new AudioFrame(data, SAMPLE_RATE, 1, data.length));
  }
}

const CACHED_GREETING = loadGreeting();

const GREETING_TRIGGER = "Le prospect vient de décrocher. Présente-toi naturellement : tu es Thomas de Kars et Associés, il a rempli un formulaire pour un projet d'isolation extérieure, demande-lui si c'est bien ça.";

async function triggerGreeting(session: voice.AgentSession): Promise<void> {
  const startTime = Date.now();
  for (let i = 0; i < 50; i++) {
    try {
      const gemini = (session as any).activity?.realtimeSession?.activeSession;
      if (gemini) {
        gemini.sendRealtimeInput({ text: GREETING_TRIGGER });
        console.info(`[agent] Greeting sent (${Date.now() - startTime}ms after onEnter)`);
        return;
      }
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 50));
  }
  console.warn('[agent] Gemini session not found — greeting skipped');
}

class KarsAgent extends voice.Agent {
  greetingSource: AudioSource | null = null;
  greetingCut = false; // levé par le barge-in pendant le greeting (voir user_state_changed)

  override async onEnter() {
    console.info('[agent] onEnter — triggering greeting');
    if (this.greetingSource && CACHED_GREETING) {
      playGreetingOnTrack(this.greetingSource, CACHED_GREETING, () => this.greetingCut);
    } else {
      // Fallback : Gemini fait tout
      triggerGreeting(this.session!);
    }
  }
}

export default defineAgent({
  // Silero VAD chargé une fois par process (modèle ONNX local). Rôle : détecter
  // la parole de l'appelant en TEMPS RÉEL pour le barge-in uniquement — les
  // tours de parole restent au VAD serveur Gemini.
  prewarm: async (proc: JobProcess) => {
    // minSpeechDuration 25ms (défaut 50) = seuil de déclenchement du barge-in —
    // abaissé à l'appel n°21 (demande Niko : coupure plus rapide). Si faux
    // positifs (bruit/écho pris pour de la parole), remonter vers 50.
    // minSilenceDuration 300ms : retour à « silence » rapide après la parole.
    proc.userData.vad = await VAD.load({ minSpeechDuration: 25, minSilenceDuration: 300 });
  },
  entry: async (ctx: JobContext) => {
    console.info(`[agent] Joining room ${ctx.room.name}`);
    await ctx.connect();

    const participant = await ctx.waitForParticipant();
    console.info(`[agent] Participant connected: ${participant.identity}`);

    const sipAttrs = participant.attributes || {};
    const callerPhone = sipAttrs['sip.phoneNumber'] || sipAttrs['sip.callerNumber'] || 'inconnu';
    console.info(`[agent] SIP call from: ${callerPhone}`);

    // --- Enregistrement transcription (un fichier .log par appel, gitignored) ---
    const callStart = Date.now();
    const fileStamp = new Date(callStart).toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const safePhone = callerPhone.replace(/[^0-9+]/g, '') || 'inconnu';
    let transcriptPath: string | null = null;
    try {
      mkdirSync('transcripts', { recursive: true });
      transcriptPath = join('transcripts', `${fileStamp}_${safePhone}.log`);
    } catch { /* dossier non créable → console seulement */ }
    const recordLine = (line: string) => {
      console.info(line);
      if (transcriptPath) {
        try { appendFileSync(transcriptPath, line + '\n'); } catch { /* ignore */ }
      }
    };
    recordLine(`# Appel ${new Date(callStart).toLocaleString('fr-FR')} — caller ${callerPhone} — room ${ctx.room.name}`);

    // Le greeting est joué hors-bande (clip pré-enregistré), donc le prompt
    // est construit avec openingHandled=true : pas d'intro générée, le bot
    // enchaîne directement sur la qualification quand le prospect parle.
    const systemPrompt = buildStaticKarsPrompt();

    const model = new google.realtime.RealtimeModel({
      // Verdict A/B modèle (appel n°12, 04/06) : 2.5 native audio
      // ('gemini-2.5-flash-native-audio-preview-12-2025') = trop LENT à
      // l'usage → retour définitif sur 3.1. Ses limites connues (mishears
      // "Sí, sí, obvio", pas de proactive audio / affective dialog) restent
      // préférables à la latence du 2.5.
      // NB : l'alias 'gemini-live-2.5-flash-native-audio' du plugin n'existe
      // PAS sur l'API (v1beta, appel n°11 KO).
      model: 'gemini-3.1-flash-live-preview',
      apiKey: process.env.GEMINI_API_KEY,
      voice: 'Charon',
      instructions: systemPrompt,
      temperature: 0.7,
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      realtimeInputConfig: {
        // VAD serveur = tours de parole + déclenchement des réponses. NE PAS
        // le désactiver : en mode manuel (appel n°14), le framework déclenche
        // les réponses via generateReply, non supporté par 3.1 → bot muet.
        // Le barge-in, lui, est géré par le VAD Silero local (voir plus bas) :
        // les signaux serveur n'arrivent qu'en fin de tour sur 3.1.
        automaticActivityDetection: {
          startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_HIGH,
          // Réglages vitesse : on détecte la fin de tour plus tôt (HIGH) et on
          // réduit l'attente de silence (500→300ms) pour que le bot réponde plus
          // vite. À recalibrer par paliers si le bot coupe des appelants qui hésitent.
          endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_HIGH,
          prefixPaddingMs: 200,
          // 300 → 650ms (appel n°15) : à 300ms, le bot plongeait dans chaque
          // micro-pause de l'appelant → génération naissante interrompue par la
          // suite de sa phrase → 3.1 met ~5-7s à s'en remettre → cascade de
          // récupérations (trou de 20s vécu). 650ms = il attend la vraie fin de
          // phrase. Coût : ~+350ms sur les tours normaux.
          silenceDurationMs: 650,
        },
      },
      // Compression de contexte (fenêtre glissante). SANS ça, Gemini Live
      // accumule TOUT l'audio de l'appel en contexte (vu dans les logs : tokens
      // audio 294→1528 et croissant), ce qui sature le contexte vers ~1 min et
      // dégrade la transcription d'entrée → la voix FR ressort en charabia /
      // autres langues, le bot "n'entend plus". La fenêtre glissante jette le
      // vieux contexte → sessions longues stables.
      contextWindowCompression: {
        slidingWindow: {},
      },
    });

    // Publier le track du greeting pre-enregistre AVANT de demarrer la session
    let greetingSource: AudioSource | null = null;
    if (CACHED_GREETING) {
      greetingSource = new AudioSource(SAMPLE_RATE, 1);
      const track = LocalAudioTrack.createAudioTrack('greeting', greetingSource);
      await ctx.room.localParticipant?.publishTrack(
        track,
        new TrackPublishOptions({ source: TrackSource.SOURCE_UNKNOWN }),
      );
    }

    const agent = new KarsAgent({
      instructions: systemPrompt,
      llm: model,
    });
    agent.greetingSource = greetingSource;

    // NB : pas de turnHandling.interruption ici — avec un realtime model en
    // VAD serveur, ce réglage est COURT-CIRCUITÉ par la lib (early return dans
    // agent_activity.js:interruptByAudioActivity si capabilities.turnDetection).
    // Les minDuration 500/200/100/50 testés n'ont jamais rien fait. Le vrai
    // barge-in est câblé à la main plus bas (VAD Silero → session.interrupt()).
    // Le vad passé ici fait tourner le VAD task local en parallèle : il met à
    // jour userState en temps réel SANS toucher aux tours (les chemins de
    // commit/EOU sont inactifs en mode realtime_llm — vérifié dans la lib).
    const session = new voice.AgentSession({
      llm: model,
      vad: ctx.proc.userData.vad as VAD,
      aecWarmupDuration: 0,
    });

    // Horodatage de la dernière transcription user reçue du serveur — sert au
    // détecteur de coupures fantômes (voir le handler user_state_changed).
    let lastUserTranscriptAt = 0;

    // Transcription complète des deux côtés, timestampée (items finaux → 1 ligne/tour, sans doublon)
    // @ts-expect-error — valid at runtime
    session.on('conversation_item_added', (ev: { createdAt?: number; item: { role: string; textContent?: string; interrupted?: boolean; createdAt?: number } }) => {
      const text = ev.item.textContent?.trim();
      if (!text) return;
      if (ev.item.role === 'user') lastUserTranscriptAt = Date.now(); // anti-fantôme (voir barge-in)
      const at = ev.createdAt ?? ev.item.createdAt ?? Date.now();
      const ts = `+${((at - callStart) / 1000).toFixed(1)}s`;
      const who = ev.item.role === 'assistant' ? 'bot ' : ev.item.role === 'user' ? 'user' : ev.item.role;
      const cut = ev.item.interrupted ? ' [coupé]' : '';
      recordLine(`[${ts}] [${who}] ${text}${cut}`);
    });

    // Annulation de bruit LiveKit. DIAGNOSTIC (29/05) : la variante
    // TelephonyBackgroundVoiceCancellation() supprime les VOIX de fond et, avec
    // l'écho de la ligne, prenait la voix de l'appelant pour du fond → Gemini
    // recevait du quasi-silence → transcription en charabia ("Allô", autres
    // langues) → "j'ai pas entendu". On passe à NoiseCancellation() : enlève le
    // bruit mais NE touche PAS aux voix. (Variantes plus agressives importées
    // au-dessus pour A/B si besoin.)
    await session.start({
      agent,
      room: ctx.room,
      inputOptions: {
        noiseCancellation: NoiseCancellation(),
      },
    });

    // Bruit de fond ambiance bureau (continu).
    const backgroundAudio = new voice.BackgroundAudioPlayer({
      ambientSound: {
        source: voice.BuiltinAudioClip.OFFICE_AMBIENCE,
        volume: 0.4,
      },
    });
    await backgroundAudio.start({ room: ctx.room, agentSession: session });

    // Clavier "prise de notes" — piloté à la main.
    //
    // On NE peut PAS utiliser l'option `thinkingSound` du package : avec un
    // modèle realtime (Gemini Live), l'agent ne passe JAMAIS par l'état
    // 'thinking' (flux listening → speaking → listening), donc thinkingSound
    // ne se déclenche jamais.
    //
    // Le hook `user → speaking` ne marche pas non plus (constaté appels n°9 et
    // n°10) : avec le VAD côté serveur de Gemini Live, le signal n'arrive qu'À
    // LA FIN du tour de parole de l'appelant, en même temps que la
    // transcription — et le bot répond ~100 ms après. Fenêtre de jeu réelle :
    // quelques millisecondes → clavier inaudible par construction.
    //
    // Déclencheur retenu : l'état AGENT.
    //   - START quand le bot passe en 'listening' (= il vient de finir de
    //     parler, l'appelant parle / réfléchit) : Thomas "prend des notes"
    //     pendant qu'il écoute. Un clip joué une fois (sans loop), il se
    //     consomme tout seul.
    //   - STOP dès que le BOT parle (agent → speaking) : jamais par-dessus sa
    //     voix.
    // Cas du greeting : le clip d'intro est hors-bande (track séparé), donc
    // l'agent est déjà 'listening' pendant qu'il joue → on bloque le clavier
    // jusqu'à la fin du greeting (durée connue + marge), puis on le lance.
    const KEYBOARD_VOLUME = 0.25;
    const keyboardClips = [voice.BuiltinAudioClip.KEYBOARD_TYPING, voice.BuiltinAudioClip.KEYBOARD_TYPING2];
    let botSpeaking = false;
    let greetingDone = false;
    let typingHandle: ReturnType<typeof backgroundAudio.play> | null = null;
    const startTyping = () => {
      if (botSpeaking || !greetingDone) return;
      if (typingHandle && !typingHandle.done()) return;
      const clip = keyboardClips[Math.floor(Math.random() * keyboardClips.length)];
      // play SANS loop : un clip joué jusqu'au bout (~qq s). Le loop=true
      // générait un flot d'« unhandled promise rejection » (abort du stream
      // bouclé) ET aucun son. stopTyping coupe la queue si le bot prend la
      // parole avant la fin du clip.
      typingHandle = backgroundAudio.play({ source: clip, volume: KEYBOARD_VOLUME });
      console.info('[agent] keyboard: start');
    };
    const stopTyping = () => {
      if (typingHandle) {
        typingHandle.stop();
        typingHandle = null;
        console.info('[agent] keyboard: stop (bot speaking)');
      }
    };

    // Déblocage du clavier à la fin du greeting (le clip démarre à l'onEnter,
    // soit ~quelques ms avant ce setTimeout — marge 300 ms pour couvrir).
    const greetingMs = CACHED_GREETING ? (CACHED_GREETING.length / SAMPLE_RATE) * 1000 : 0;
    setTimeout(() => {
      greetingDone = true;
      startTyping();
    }, greetingMs + 300);

    // --- Watchdog anti-mutisme (appel n°16) ---
    // Gemini 3.1 peut cesser de traiter l'audio EN PLEINE SESSION : plus aucun
    // message serveur (même pas de transcription), mais la connexion reste
    // « vivante » (sessionResumptionUpdate continue). Vécu à ~75 s d'appel :
    // l'appelant parle dans le vide, définitivement. Même famille que la zone
    // morte au démarrage (appels n°1/n°9).
    // Détection : le VAD local voit l'appelant finir un tour de parole réel
    // (≥ 700 ms — filtre les toux/bruits) ; si dans les 10 s le bot n'a pas
    // commencé à répondre, on force une reconnexion via markRestartNeeded()
    // → le plugin rouvre la session avec le handle de sessionResumption (la
    // conversation reprend où elle en était), puis on souffle au bot de
    // s'excuser et de faire répéter.
    const WATCHDOG_MS = 10_000;
    const MIN_REAL_SPEECH_MS = 700;
    let watchdog: NodeJS.Timeout | null = null;
    let userSpeakingSince = 0;
    const disarmWatchdog = () => {
      if (watchdog) { clearTimeout(watchdog); watchdog = null; }
    };
    const nudgeAfterRestart = () => {
      // Via la FILE du plugin (sendClientEvent) — surtout pas via la session
      // brute (activeSession) : au moment de la reconnexion c'est encore
      // l'ancienne session en train de fermer → l'envoi direct a fait clore
      // Gemini en 1007 "invalid argument" → AgentSession tuée (appel n°17).
      // markRestartNeeded() vient de recréer la file (synchrone) : ce message
      // sera consommé par la NOUVELLE session, après son setup.
      try {
        (session as any).activity?.realtimeSession?.sendClientEvent?.({
          type: 'realtime_input',
          value: { text: "(Problème technique : la ligne a coupé quelques secondes et tu n'as pas entendu la dernière phrase du prospect. Excuse-toi brièvement et demande-lui de répéter.)" },
        });
        console.info('[agent] watchdog: relance mise en file pour la nouvelle session');
      } catch (e) {
        console.warn('[agent] watchdog: échec de la relance', e);
      }
    };
    const armWatchdog = () => {
      disarmWatchdog();
      watchdog = setTimeout(() => {
        watchdog = null;
        console.warn(`[agent] watchdog: Gemini muet ${WATCHDOG_MS / 1000}s après une prise de parole — reconnexion forcée`);
        try {
          (session as any).activity?.realtimeSession?.markRestartNeeded?.();
          nudgeAfterRestart();
        } catch (e) {
          console.warn('[agent] watchdog: échec reconnexion', e);
        }
      }, WATCHDOG_MS);
    };

    // @ts-expect-error — valid at runtime
    session.on('agent_state_changed', (ev: { oldState: string; newState: string }) => {
      if (ev.newState === 'speaking') {
        botSpeaking = true;
        stopTyping();
        disarmWatchdog(); // le bot répond → Gemini est vivant
      } else {
        botSpeaking = false;
        if (ev.newState === 'listening') startTyping();
      }
    });

    // FAUX POSITIF WATCHDOG (appel n°21) : agent_state peut rester coincé sur
    // 'speaking' pendant tout l'appel (une seule transition observée au n°21)
    // → le disarm ci-dessus ne refire jamais, et le watchdog a tué une session
    // SAINE pendant que le bot parlait (tir à 10 s pile pendant le playout de
    // « Je suis Thomas… », réponse partie 0,7 s après la question). Le vrai
    // signal « Gemini répond » est speech_created (= onGenerationCreated du
    // chemin realtime, le « Creating speech handle » des logs) : il fire à
    // CHAQUE génération, état agent figé ou pas.
    // @ts-expect-error — valid at runtime
    session.on('speech_created', () => {
      disarmWatchdog(); // une génération démarre → Gemini est vivant
    });

    // Barge-in TEMPS RÉEL (04/06, appels n°13/n°14). Le VAD serveur de 3.1
    // n'émet ses signaux qu'en fin de tour → le framework ne peut pas couper
    // le bot pendant qu'il parle. Le VAD Silero local (passé à la session)
    // détecte la parole de l'appelant en ~50-100 ms et met à jour userState →
    // si le bot parle à ce moment-là, on coupe le playout nous-mêmes.
    // Si faux positifs (écho de ligne / bruit pris pour de la parole → le bot
    // se couperait tout seul en parlant) : monter activationThreshold du VAD
    // (défaut 0.5) dans le prewarm.
    // COUPURES FANTÔMES (appel n°22, 06/06) : avec minSpeechDuration 25 ms, un
    // burst d'écho/bruit peut déclencher le barge-in et couper le bot en pleine
    // phrase pour rien (vécu à 12:34:04 : réponse coupée, AUCUNE transcription
    // user → 7 s de blanc → « Vous disiez, pardon ? »). On garde la coupure
    // immédiate (rapidité), mais si le burst était court (< PHANTOM_MAX_MS) et
    // qu'aucune transcription user n'arrive dans PHANTOM_CONFIRM_MS, c'était un
    // fantôme (ou un simple « hm » d'écoute) → on souffle au bot de reprendre
    // sa phrase. Même canal que la relance watchdog (sendClientEvent, validé n°18).
    const PHANTOM_MAX_MS = 450;
    const PHANTOM_CONFIRM_MS = 1200;
    let bargeInAt = 0;

    // @ts-expect-error — valid at runtime
    session.on('user_state_changed', (ev: { oldState: string; newState: string }) => {
      if (ev.newState === 'speaking') {
        userSpeakingSince = Date.now();
        disarmWatchdog(); // l'appelant reparle → on repartira de la fin de SA phrase
        // Barge-in PENDANT le greeting (06/06, appel de l'ami de Niko : il a
        // parlé à +5 s, le greeting de 7,2 s a continué par-dessus lui). Le
        // greeting vit sur un track séparé de la session → session.interrupt()
        // ne le touche pas. Coupure : flag (stoppe la boucle de push) +
        // clearQueue() (vide le ~1 s de buffer local). Gemini entend l'appelant
        // depuis le début de session → il répondra normalement à ce qui est dit.
        if (!greetingDone) {
          agent.greetingCut = true;
          try { greetingSource?.clearQueue(); } catch { /* queue déjà vide */ }
          greetingDone = true;
          console.info('[agent] greeting coupé (parole pendant le greeting)');
        }
        if (botSpeaking) {
          try {
            session.interrupt();
            bargeInAt = Date.now();
            console.info('[agent] barge-in: bot coupé (VAD local)');
          } catch { /* rien à couper */ }
        }
      } else if (ev.oldState === 'speaking') {
        const speechMs = Date.now() - userSpeakingSince;
        // Fin d'un tour de parole réel → Gemini doit donner signe de vie
        // (réponse) dans les WATCHDOG_MS, sinon reconnexion.
        if (speechMs >= MIN_REAL_SPEECH_MS) armWatchdog();
        // Burst court juste après une coupure → vérifier que c'était bien l'appelant
        if (bargeInAt && speechMs < PHANTOM_MAX_MS && userSpeakingSince >= bargeInAt - 100) {
          const cutAt = bargeInAt;
          setTimeout(() => {
            if (lastUserTranscriptAt < cutAt) {
              // Aucune transcription depuis la coupure → fantôme : on reprend
              try {
                (session as any).activity?.realtimeSession?.sendClientEvent?.({
                  type: 'realtime_input',
                  value: { text: "(Un bruit de ligne t'a interrompu — le prospect n'a rien dit. Reprends ta phrase là où tu en étais, naturellement, sans t'excuser.)" },
                });
                console.info('[agent] anti-fantôme: reprise demandée (coupure sans transcription)');
              } catch (e) {
                console.warn('[agent] anti-fantôme: échec de la reprise', e);
              }
            }
          }, PHANTOM_CONFIRM_MS);
          bargeInAt = 0;
        }
      }
    });

    console.info('[agent] Session started — ambiance bureau + clavier manuel + barge-in VAD local');
  },
});

// VRAIE CAUSE des morts en série du 04/06 soir : « runner initialization
// timed out » — le spawn d'un process de job (import tsx + ONNX Silero)
// prend ~9-11 s sur cette machine, pile sur le initializeProcessTimeout par
// défaut (10 s). Quand il perd la course, la lib abandonne le process EN
// PLEIN APPEL (« job process orphaned », bot mort à +25 s — appel de 23:06)
// et le pool idle hérite d'un channel fermé → ERR_IPC_CHANNEL_CLOSED →
// crash du worker entier (22:35, 23:00). Fix : timeout 60 s + retour du
// pool (1 process pré-chauffé = décroché immédiat).
cli.runApp(new ServerOptions({
  agent: import.meta.filename,
  numIdleProcesses: 1,
  initializeProcessTimeout: 60_000,
}));
