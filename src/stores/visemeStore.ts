// ── Shared viseme store ────────────────────────────────────────────────
// Module-level mutable state shared between useVoiceLive (outside Canvas)
// and Avatar (inside Canvas / useFrame). No React state needed since the
// Avatar reads this every frame via useFrame.

/**
 * Mapping from Azure Viseme IDs (0–21) to Ready Player Me morph target mixes.
 *
 * Azure viseme reference:
 *   0  = Silence              14 = r, ɝ
 *   1  = æ, ə, ʌ             15 = l
 *   2  = ɑ                    16 = s, z
 *   3  = ɔ                    17 = ʃ, tʃ, dʒ, ʒ
 *   4  = e, ɪ                 18 = ð
 *   5  = ɛ                    19 = f, v
 *   6  = ɝ                    20 = d, t, n, θ
 *   7  = j, i, ɪ              21 = k, g, ŋ
 *   8  = w, u
 *   9  = o
 *   10 = aʊ
 *   11 = ɔɪ
 *   12 = aɪ
 *   13 = h
 */
export const azureVisemeToMorphTargets: Record<
  number,
  Record<string, number>
> = {
  0: { viseme_sil: 1 },
  1: { viseme_aa: 0.8, viseme_E: 0.2 },
  2: { viseme_aa: 1.0 },
  3: { viseme_O: 0.9, viseme_aa: 0.1 },
  4: { viseme_E: 0.6, viseme_I: 0.4 },
  5: { viseme_E: 1.0 },
  6: { viseme_RR: 0.8, viseme_E: 0.2 },
  7: { viseme_I: 0.8, viseme_E: 0.2 },
  8: { viseme_U: 0.9, viseme_O: 0.1 },
  9: { viseme_O: 1.0 },
  10: { viseme_aa: 0.6, viseme_U: 0.4 },
  11: { viseme_O: 0.5, viseme_I: 0.5 },
  12: { viseme_aa: 0.6, viseme_I: 0.4 },
  13: { viseme_TH: 0.4, viseme_sil: 0.6 },
  14: { viseme_RR: 1.0 },
  15: { viseme_nn: 0.7, viseme_DD: 0.3 },
  16: { viseme_SS: 1.0 },
  17: { viseme_CH: 1.0 },
  18: { viseme_TH: 1.0 },
  19: { viseme_FF: 1.0 },
  20: { viseme_DD: 0.7, viseme_nn: 0.3 },
  21: { viseme_kk: 0.8, viseme_SS: 0.2 },
};

// Fixed cadence per viseme type (since audioOffset is always 0 from Azure)
const SPEECH_VISEME_DURATION_MS = 70;   // ~14 visemes/sec for speech phonemes
const SILENCE_VISEME_DURATION_MS = 250; // Longer hold for pauses / silence

export const visemeStore = {
  /** Current Azure viseme ID (0–21) — consumed by Avatar each frame */
  currentVisemeId: 0,
  /** Whether the voice-live session is actively playing audio */
  isLive: false,

  // ── Queue-based playback ──────────────────────────────────────────
  /** Queued viseme IDs waiting to be played */
  _queue: [] as number[],
  /** Precomputed cumulative timestamps (ms) for each viseme in the queue */
  _timestamps: [] as number[],
  /** Timestamp (performance.now ms) when audio playback started */
  _playbackStartTime: 0,
  /** Whether timestamps have been computed for the current queue length */
  _timestampsComputed: 0,

  /** Push a viseme into the queue (called by useVoiceLive on viseme_chunk) */
  enqueue(visemeId: number) {
    this._queue.push(visemeId);
  },

  /** Signal that audio playback is starting — begin consuming the queue */
  startPlayback() {
    this.isLive = true;
    this._playbackStartTime = performance.now();
    this._timestampsComputed = 0;
    this._timestamps = [];
  },

  /** Compute timestamps for any new visemes added since last computation */
  _computeTimestamps() {
    const start = this._timestampsComputed;
    if (start >= this._queue.length) return;

    for (let i = start; i < this._queue.length; i++) {
      const prevEnd = i > 0 ? this._timestamps[i - 1] : 0;
      const duration =
        this._queue[i] === 0
          ? SILENCE_VISEME_DURATION_MS
          : SPEECH_VISEME_DURATION_MS;
      this._timestamps[i] = prevEnd + duration;
    }
    this._timestampsComputed = this._queue.length;
  },

  /** Called by Avatar every frame to advance the viseme based on elapsed time */
  tick() {
    if (!this.isLive || this._queue.length === 0) return;

    // Recompute timestamps if new visemes were added since last tick
    this._computeTimestamps();

    const elapsed = performance.now() - this._playbackStartTime;

    // Binary-ish search: find the viseme whose cumulative time we're in
    let idx = 0;
    for (let i = 0; i < this._timestamps.length; i++) {
      if (elapsed < this._timestamps[i]) {
        idx = i;
        break;
      }
      idx = i;
    }

    this.currentVisemeId = this._queue[idx];
  },

  /** Reset everything (on disconnect, cancel, or playback end) */
  reset() {
    this.currentVisemeId = 0;
    this.isLive = false;
    this._queue = [];
    this._timestamps = [];
    this._playbackStartTime = 0;
    this._timestampsComputed = 0;
  },
};
