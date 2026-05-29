/**
 * Noise Gate FrameProcessor — filtre le bruit de fond sans toucher aux silences.
 *
 * Principe :
 *   - Calcule l'energie RMS de chaque frame audio
 *   - Si l'energie est sous le seuil → attenue l'audio (bruit de fond)
 *   - Si l'energie est au-dessus → laisse passer (parole)
 *   - Les silences naturels sont preserves (energie = 0, pas modifie)
 *
 * Compatible avec le VAD de Gemini Realtime (ne supprime pas les silences).
 */

import { FrameProcessor, AudioFrame } from '@livekit/rtc-node';

export class NoiseGateProcessor extends FrameProcessor<AudioFrame> {
  private enabled = true;
  private threshold: number;
  private attackMs: number;
  private releaseMs: number;
  private gateOpen = false;
  private lastTransitionTime = 0;

  /**
   * @param threshold - Seuil RMS en dessous duquel l'audio est attenue (0-32768). Default: 300
   * @param attackMs - Temps pour ouvrir le gate quand la parole est detectee. Default: 10ms
   * @param releaseMs - Temps pour fermer le gate apres la fin de la parole. Default: 150ms
   */
  constructor(threshold = 300, attackMs = 10, releaseMs = 150) {
    super();
    this.threshold = threshold;
    this.attackMs = attackMs;
    this.releaseMs = releaseMs;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  process(frame: AudioFrame): AudioFrame {
    if (!this.enabled) return frame;

    const data = frame.data;
    const rms = this.calculateRMS(data);
    const now = Date.now();

    if (rms >= this.threshold) {
      // Signal au-dessus du seuil → ouvrir le gate
      if (!this.gateOpen) {
        const elapsed = now - this.lastTransitionTime;
        if (elapsed >= this.attackMs) {
          this.gateOpen = true;
          this.lastTransitionTime = now;
        }
      }
    } else {
      // Signal en dessous du seuil → fermer le gate (apres release)
      if (this.gateOpen) {
        const elapsed = now - this.lastTransitionTime;
        if (elapsed >= this.releaseMs) {
          this.gateOpen = false;
          this.lastTransitionTime = now;
        }
      }
    }

    if (!this.gateOpen && rms > 0) {
      // Gate ferme et il y a du signal → attenue fortement (x0.05 = -26dB)
      const attenuated = new Int16Array(data.length);
      for (let i = 0; i < data.length; i++) {
        attenuated[i] = Math.round(data[i] * 0.05);
      }
      return new AudioFrame(
        attenuated,
        frame.sampleRate,
        frame.channels,
        frame.samplesPerChannel,
      );
    }

    // Gate ouvert ou silence naturel → passer tel quel
    return frame;
  }

  close(): void {
    this.enabled = false;
  }

  private calculateRMS(data: Int16Array): number {
    if (data.length === 0) return 0;
    let sum = 0;
    for (let i = 0; i < data.length; i++) {
      sum += data[i] * data[i];
    }
    return Math.sqrt(sum / data.length);
  }
}
