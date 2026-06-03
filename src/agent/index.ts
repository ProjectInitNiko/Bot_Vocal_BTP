/**
 * Bras Droit Voice — Agent vocal LiveKit + Gemini 3.1 Flash Live
 *
 * Pipeline :
 *   Twilio SIP → LiveKit Room → Gemini Live 3.1 (Charon)
 *
 * Gemini gere tout : greeting, VAD, turn detection, transcription, reponses.
 * C'est la version qui marche le mieux : voix naturelle, reponses rapides,
 * barge-in fonctionnel. Le greeting prend 2-3s (generation Gemini).
 *
 * Usage:
 *   npx tsx src/agent/index.ts dev
 *   node dist/agent/index.js start
 */

import { readFileSync, appendFileSync, mkdirSync } from 'fs';
import { join } from 'path';
import { cli, type JobContext, voice, ServerOptions, defineAgent } from '@livekit/agents';
import { beta as google } from '@livekit/agents-plugin-google';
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

async function playGreetingOnTrack(source: AudioSource, audio: Int16Array): Promise<void> {
  for (let offset = 0; offset < audio.length; offset += FRAME_SAMPLES) {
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

  override async onEnter() {
    console.info('[agent] onEnter — triggering greeting');
    if (this.greetingSource && CACHED_GREETING) {
      playGreetingOnTrack(this.greetingSource, CACHED_GREETING);
    } else {
      // Fallback : Gemini fait tout
      triggerGreeting(this.session!);
    }
  }
}

export default defineAgent({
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
      model: 'gemini-3.1-flash-live-preview',
      apiKey: process.env.GEMINI_API_KEY,
      voice: 'Charon',
      instructions: systemPrompt,
      temperature: 0.7,
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      realtimeInputConfig: {
        automaticActivityDetection: {
          startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_HIGH,
          // Réglages vitesse : on détecte la fin de tour plus tôt (HIGH) et on
          // réduit l'attente de silence (500→300ms) pour que le bot réponde plus
          // vite. À recalibrer par paliers si le bot coupe des appelants qui hésitent.
          endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_HIGH,
          prefixPaddingMs: 200,
          silenceDurationMs: 300,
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

    const session = new voice.AgentSession({
      llm: model,
      aecWarmupDuration: 0,
      turnHandling: {
        // minDuration 500ms (défaut) → 200ms : le bot s'arrête après ~200ms de
        // parole de l'appelant au lieu d'une demi-seconde = barge-in plus vif.
        // Plus sûr maintenant que l'input est nettoyé (noise cancellation
        // téléphonie). Si faux positif, falseInterruptionTimeout (2s) le fait
        // reprendre tout seul.
        interruption: { mode: 'vad', minDuration: 200 },
      },
    });

    // Transcription complète des deux côtés, timestampée (items finaux → 1 ligne/tour, sans doublon)
    // @ts-expect-error — valid at runtime
    session.on('conversation_item_added', (ev: { createdAt?: number; item: { role: string; textContent?: string; interrupted?: boolean; createdAt?: number } }) => {
      const text = ev.item.textContent?.trim();
      if (!text) return;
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
    // ne se déclenche jamais. On reproduit l'effet à la main sur les états qui
    // existent vraiment :
    //   - START quand l'APPELANT parle (user → speaking) : le bot "prend des
    //     notes" pendant qu'on lui parle, et le clavier continue pendant le
    //     court temps de traitement (l'agent reste 'listening' jusqu'à sa 1re
    //     frame audio).
    //   - STOP dès que le BOT parle (agent → speaking) : jamais par-dessus sa
    //     voix. C'est ce qui manquait à l'ancien hook (clip qui débordait).
    // Le greeting (clip hors-bande) n'est pas couvert : l'appelant ne parle pas
    // encore à ce moment → pas de clavier sur l'intro. Volume subtil.
    const KEYBOARD_VOLUME = 0.25;
    const keyboardClips = [voice.BuiltinAudioClip.KEYBOARD_TYPING, voice.BuiltinAudioClip.KEYBOARD_TYPING2];
    let botSpeaking = false;
    let typingHandle: ReturnType<typeof backgroundAudio.play> | null = null;
    const startTyping = () => {
      if (botSpeaking) return;
      if (typingHandle && !typingHandle.done()) return;
      const clip = keyboardClips[Math.floor(Math.random() * keyboardClips.length)];
      // play SANS loop : un clip joué jusqu'au bout (~qq s). Le loop=true
      // générait un flot d'« unhandled promise rejection » (abort du stream
      // bouclé) ET aucun son. Le clip se consomme pendant que l'appelant parle ;
      // stopTyping coupe la queue si le bot prend la parole avant la fin.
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

    // @ts-expect-error — valid at runtime
    session.on('user_state_changed', (ev: { oldState: string; newState: string }) => {
      if (ev.newState === 'speaking') startTyping();
    });
    // @ts-expect-error — valid at runtime
    session.on('agent_state_changed', (ev: { oldState: string; newState: string }) => {
      if (ev.newState === 'speaking') {
        botSpeaking = true;
        stopTyping();
      } else {
        botSpeaking = false;
      }
    });

    console.info('[agent] Session started — ambiance bureau + clavier manuel (start user-speaking, stop bot-speaking)');
  },
});

cli.runApp(new ServerOptions({ agent: import.meta.filename }));
