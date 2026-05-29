/**
 * Genere le greeting audio avec Gemini Live (voix Charon) et le sauvegarde sur disque.
 * A lancer UNE SEULE FOIS. Le fichier genere est reutilise a chaque appel.
 *
 * Usage:
 *   export $(grep -v '^#' .env | grep -v '^\s*$' | xargs)
 *   npx tsx src/scripts/generate-greeting.ts
 */

import { GoogleGenAI, Modality, type LiveServerMessage } from '@google/genai';
import { writeFileSync } from 'fs';

const GREETING_INSTRUCTION = "Le prospect vient de décrocher. Dis UNIQUEMENT cette phrase et rien d'autre après : Bonjour c'est Thomas de l'entreprise Kars et Associés, vous avez rempli un formulaire récemment pour un projet d'isolation extérieure, c'est bien ça ? — Arrête-toi après cette question, attends sa réponse.";

const SAMPLE_RATE = 24000;
// Pas de limite — Gemini s'arrete naturellement apres sa phrase

async function generate() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.error('GEMINI_API_KEY manquante');
    process.exit(1);
  }

  const genAI = new GoogleGenAI({ apiKey });
  const audioChunks: Int16Array[] = [];

  console.log('Connexion a Gemini Live (Charon)...');

  const audio = await new Promise<Int16Array>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Timeout 20s')), 20000);
    let sessionRef: any = null;

    genAI.live.connect({
      model: 'gemini-3.1-flash-live-preview',
      config: {
        responseModalities: [Modality.AUDIO],
        systemInstruction: {
          parts: [{
            text: "Tu es Thomas, tu bosses chez Kars et Associés. Tu es un mec normal, détendu, sympa. Tu parles comme un vrai humain au téléphone. Ton ton est naturel, conversationnel.",
          }],
        },
        speechConfig: {
          voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Charon' } },
        },
      },
      callbacks: {
        onopen: () => console.log('Connecte. Generation en cours...'),
        onmessage: (msg: LiveServerMessage) => {
          const parts = msg.serverContent?.modelTurn?.parts;
          if (parts) {
            for (const part of parts) {
              if (part.inlineData?.data) {
                const binaryString = atob(part.inlineData.data);
                const bytes = new Uint8Array(binaryString.length);
                for (let i = 0; i < binaryString.length; i++) {
                  bytes[i] = binaryString.charCodeAt(i);
                }
                audioChunks.push(new Int16Array(bytes.buffer));
              }
            }
          }
          if (msg.serverContent?.turnComplete) {
            clearTimeout(timeout);
            const totalLength = audioChunks.reduce((sum, c) => sum + c.length, 0);
            const combined = new Int16Array(totalLength);
            let offset = 0;
            for (const chunk of audioChunks) {
              combined.set(chunk, offset);
              offset += chunk.length;
            }
            if (sessionRef) sessionRef.close();
            resolve(combined);
          }
        },
        onerror: (err: any) => {
          clearTimeout(timeout);
          reject(err);
        },
        onclose: () => {},
      },
    }).then((session) => {
      sessionRef = session;
      session.sendRealtimeInput({ text: GREETING_INSTRUCTION });
    }).catch(reject);
  });

  const duration = (audio.length / SAMPLE_RATE).toFixed(1);
  console.log(`Audio genere : ${audio.length} samples (${duration}s)`);

  const outPath = 'prompts/greeting.pcm';
  writeFileSync(outPath, Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength));
  console.log(`Sauvegarde : ${outPath} (${(audio.byteLength / 1024).toFixed(0)} KB)`);
  console.log('\nEcoute le fichier et relance si la phrase ne te plait pas.');
  console.log('Le fichier sera utilise automatiquement par l\'agent.');
}

generate().catch((err) => {
  console.error('Erreur:', err.message);
  process.exit(1);
});
