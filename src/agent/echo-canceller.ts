/**
 * AEC (Acoustic Echo Cancellation) custom.
 *
 * On connait exactement l'audio que le bot envoie (reference).
 * Quand l'audio du caller arrive, on trouve l'echo du bot dedans
 * (en cherchant le meilleur decalage temporel par cross-correlation)
 * et on le soustrait. Resultat : Gemini recoit la voix du caller propre.
 *
 * Algorithme : block-based cross-correlation + subtraction
 * - Stocke le reference audio dans un ring buffer
 * - Estime le delai par cross-correlation normalisee (toutes les ~1s)
 * - Soustrait le signal reference decale et mis a l'echelle
 */

import { AudioFrame } from '@livekit/rtc-node';

export class EchoCanceller {
  private refBuffer: Float32Array;
  private bufferLen: number;
  private writePos = 0;
  private refSampleRate: number;

  // Estimation du delai
  private estimatedDelaySamples = -1;
  private echoScale = 0;
  private frameCount = 0;
  private readonly RECALIBRATE_EVERY = 50; // Re-estimer le delai toutes les ~50 frames (~1s)

  // Plage de recherche du delai
  private readonly MIN_DELAY_MS = 60;
  private readonly MAX_DELAY_MS = 400;
  private readonly DELAY_STEP_MS = 10;

  // Seuil de correlation pour accepter l'estimation
  private readonly MIN_CORRELATION = 0.25;

  constructor(refSampleRate: number, bufferDurationMs = 600) {
    this.refSampleRate = refSampleRate;
    this.bufferLen = Math.floor(refSampleRate * bufferDurationMs / 1000);
    this.refBuffer = new Float32Array(this.bufferLen);
  }

  /**
   * Ajouter des samples de reference (audio de sortie du bot).
   * Appeler a chaque captureFrame.
   */
  pushReference(samples: Int16Array): void {
    for (let i = 0; i < samples.length; i++) {
      this.refBuffer[this.writePos] = samples[i] / 32768;
      this.writePos = (this.writePos + 1) % this.bufferLen;
    }
  }

  /**
   * Traiter un frame audio d'entree : soustraire l'echo estime.
   * Retourne un nouveau AudioFrame avec l'echo reduit.
   */
  processFrame(frame: AudioFrame): AudioFrame {
    this.frameCount++;
    const inputData = frame.data;
    const inputSampleRate = frame.sampleRate;
    const len = inputData.length;
    if (len === 0) return frame;

    // Pas assez de reference audio → rien a annuler
    if (!this.hasReferenceEnergy()) {
      return frame;
    }

    // Re-estimer le delai periodiquement
    if (this.estimatedDelaySamples < 0 || this.frameCount % this.RECALIBRATE_EVERY === 0) {
      this.estimateDelay(inputData, inputSampleRate);
    }

    // Pas de delai estime → pas d'annulation
    if (this.estimatedDelaySamples < 0 || this.echoScale < 0.05) {
      return frame;
    }

    // Soustraire l'echo
    const rateRatio = this.refSampleRate / inputSampleRate;
    const output = new Int16Array(len);

    for (let i = 0; i < len; i++) {
      const inputSample = inputData[i] / 32768;

      // Position dans le buffer reference (avec conversion de sample rate)
      const refOffset = Math.floor((len - i) * rateRatio) + this.estimatedDelaySamples;
      const refIdx = (this.writePos - refOffset + this.bufferLen * 2) % this.bufferLen;
      const refSample = this.refBuffer[refIdx];

      // Soustraire l'echo estime
      const cancelled = inputSample - refSample * this.echoScale;
      output[i] = Math.max(-32768, Math.min(32767, Math.round(cancelled * 32768)));
    }

    return new AudioFrame(output, frame.sampleRate, frame.channels, frame.samplesPerChannel);
  }

  /**
   * Estimer le delai entre la reference et l'echo dans l'input
   * par cross-correlation normalisee.
   */
  private estimateDelay(inputData: Int16Array, inputSampleRate: number): void {
    const rateRatio = this.refSampleRate / inputSampleRate;
    const minDelay = Math.floor(this.MIN_DELAY_MS * this.refSampleRate / 1000);
    const maxDelay = Math.floor(this.MAX_DELAY_MS * this.refSampleRate / 1000);
    const step = Math.floor(this.DELAY_STEP_MS * this.refSampleRate / 1000);

    const blockLen = inputData.length;
    let bestNormCorr = -Infinity;
    let bestDelay = -1;

    // Pre-calcul energie input
    let inpPow = 0;
    for (let i = 0; i < blockLen; i++) {
      const s = inputData[i] / 32768;
      inpPow += s * s;
    }
    if (inpPow < 1e-8) return; // Silence, pas de correlation possible

    for (let delay = minDelay; delay <= maxDelay; delay += step) {
      let corr = 0;
      let refPow = 0;

      for (let i = 0; i < blockLen; i++) {
        const inp = inputData[i] / 32768;
        const refOffset = Math.floor((blockLen - i) * rateRatio) + delay;
        const refIdx = (this.writePos - refOffset + this.bufferLen * 2) % this.bufferLen;
        const ref = this.refBuffer[refIdx];
        corr += inp * ref;
        refPow += ref * ref;
      }

      const norm = Math.sqrt(refPow * inpPow);
      const normCorr = norm > 1e-8 ? corr / norm : 0;

      if (normCorr > bestNormCorr) {
        bestNormCorr = normCorr;
        bestDelay = delay;
      }
    }

    // Accepter seulement si la correlation est assez forte
    if (bestNormCorr > this.MIN_CORRELATION && bestDelay >= 0) {
      this.estimatedDelaySamples = bestDelay;
      // L'echelle de l'echo : entre 0.1 et 0.8 (conservateur)
      this.echoScale = Math.min(0.8, Math.max(0.1, bestNormCorr * 0.9));

      if (this.frameCount % (this.RECALIBRATE_EVERY * 5) === 0) {
        const delayMs = Math.round(bestDelay / this.refSampleRate * 1000);
        console.info(`[aec] delay=${delayMs}ms scale=${this.echoScale.toFixed(2)} corr=${bestNormCorr.toFixed(2)}`);
      }
    }
  }

  /**
   * Verifier si le buffer reference contient du signal (le bot parle).
   */
  private hasReferenceEnergy(): boolean {
    // Verifier les dernieres ~100ms
    const window = Math.min(this.bufferLen, Math.floor(this.refSampleRate * 0.1));
    let energy = 0;
    for (let i = 0; i < window; i++) {
      const idx = (this.writePos - 1 - i + this.bufferLen * 2) % this.bufferLen;
      energy += this.refBuffer[idx] * this.refBuffer[idx];
    }
    return (energy / window) > 0.0001;
  }
}
