/**
 * SpeakerDetector v2 — Multi-feature speaker diarisation
 *
 * Improvements over v1
 * ────────────────────
 * 1. TWO features per frame: pitch (F0) + spectral centroid (voice brightness)
 *    Combined distance is far more discriminative than pitch alone.
 * 2. Tighter pitch tolerance (25 Hz vs 38 Hz before).
 * 3. Turn-boundary detection: after silence ≥ TURN_GAP_MS, the detector
 *    enters "fresh eyes" mode and is more willing to register a new speaker.
 * 4. Profile requires only 3 samples to lock in (vs 5 before) so it
 *    starts distinguishing voices faster.
 * 5. Exports speakerForSegment(startMs, endMs) so MicTranscript can
 *    attribute finalised text to whoever spoke MOST in that window.
 */

/* ── Pitch via YIN autocorrelation ────────────────────────────────────────── */
function detectPitch(buf, sampleRate) {
  const n = buf.length
  let rms = 0
  for (let i = 0; i < n; i++) rms += buf[i] * buf[i]
  rms = Math.sqrt(rms / n)
  if (rms < 0.012) return -1   // silence

  const half = n >> 1
  const corr = new Float32Array(half)
  for (let lag = 0; lag < half; lag++) {
    let s = 0
    for (let i = 0; i < half; i++) s += buf[i] * buf[i + lag]
    corr[lag] = s
  }

  let d = 1
  while (d < half - 1 && corr[d] > corr[d + 1]) d++

  const minL = Math.floor(sampleRate / 350)   // upper bound 350 Hz
  const maxL = Math.floor(sampleRate / 60)    // lower bound 60 Hz
  let maxV = 0, bestLag = -1
  for (let i = Math.max(d, minL); i < Math.min(half, maxL); i++) {
    if (corr[i] > maxV) { maxV = corr[i]; bestLag = i }
  }

  if (bestLag < 0 || maxV < corr[0] * 0.42) return -1
  return sampleRate / bestLag
}

/* ── Spectral centroid (voice brightness) ─────────────────────────────────── */
function computeCentroid(freqData, sampleRate, fftSize) {
  let weightedSum = 0, total = 0
  const binHz = sampleRate / fftSize
  for (let i = 1; i < freqData.length; i++) {
    const power = Math.max(0, freqData[i] + 140)  // shift from dB range
    weightedSum += i * binHz * power
    total += power
  }
  return total > 0 ? weightedSum / total : -1
}

/* ── Speaker profile ──────────────────────────────────────────────────────── */
class SpeakerProfile {
  constructor(id, pitch, centroid) {
    this.id      = id
    this.count   = 1
    this._pitches   = pitch > 0   ? [pitch]    : []
    this._centroids = centroid > 0 ? [centroid] : []
    this.pitchMean    = pitch
    this.centroidMean = centroid
  }

  update(pitch, centroid) {
    const cap = 50
    if (pitch > 0) {
      this._pitches.push(pitch)
      if (this._pitches.length > cap) this._pitches.shift()
      this.pitchMean = this._pitches.reduce((a, b) => a + b, 0) / this._pitches.length
    }
    if (centroid > 0) {
      this._centroids.push(centroid)
      if (this._centroids.length > cap) this._centroids.shift()
      this.centroidMean = this._centroids.reduce((a, b) => a + b, 0) / this._centroids.length
    }
    this.count++
  }

  /** Combined distance score (lower = more similar) */
  distanceTo(pitch, centroid) {
    let score = 0, terms = 0
    if (pitch > 0 && this.pitchMean > 0) {
      score += Math.abs(this.pitchMean - pitch) / 25   // normalised by tolerance
      terms++
    }
    if (centroid > 0 && this.centroidMean > 0) {
      score += Math.abs(this.centroidMean - centroid) / 400
      terms++
    }
    return terms > 0 ? score / terms : Infinity
  }
}

/* ── Timeline entry — for segment attribution ─────────────────────────────── */
// { ts: number (ms since epoch), speaker: string }

/* ── Main detector ────────────────────────────────────────────────────────── */
export class SpeakerDetector {
  constructor({
    pitchTolerance    = 25,   // Hz — tighter than before
    centroidTolerance = 400,  // Hz (spectral centroid range)
    distanceThreshold = 1.0,  // combined distance to be "same speaker"
    newSpeakerBoost   = 0.65, // lower threshold after a turn boundary
    minProfileSamples = 3,    // faster lock-in
    silenceDuration   = 700,  // ms of silence → turn boundary
    turnGapMs         = 800,  // min gap to flag potential speaker change
    analysisInterval  = 75,   // ms between analysis frames
  } = {}) {
    this.pitchTolerance    = pitchTolerance
    this.centroidTolerance = centroidTolerance
    this.distanceThreshold = distanceThreshold
    this.newSpeakerBoost   = newSpeakerBoost
    this.minProfileSamples = minProfileSamples
    this.silenceDuration   = silenceDuration
    this.turnGapMs         = turnGapMs
    this.analysisInterval  = analysisInterval

    this.profiles        = []
    this.currentSpeaker  = null
    this.isSpeaking      = false
    this.afterTurnBoundary = false   // true for one analysis frame after silence
    this._silenceTimer   = null
    this._intervalId     = null

    // Timeline: [{ts, speaker}] — used for segment attribution
    this._timeline = []

    this._audioCtx = null
    this._analyser = null
    this._source   = null
    this._timeBuf  = null
    this._freqBuf  = null

    this.onSpeakerChange       = null
    this.onParticipantsUpdate  = null
  }

  /* ── Public API ─────────────────────────────────────────────────────────── */

  start(mediaStream) {
    this._audioCtx = new (window.AudioContext || window.webkitAudioContext)()
    this._analyser = this._audioCtx.createAnalyser()
    this._analyser.fftSize = 2048
    this._analyser.smoothingTimeConstant = 0.5

    this._source = this._audioCtx.createMediaStreamSource(mediaStream)
    this._source.connect(this._analyser)

    this._timeBuf = new Float32Array(this._analyser.fftSize)
    this._freqBuf = new Float32Array(this._analyser.frequencyBinCount)

    this._intervalId = setInterval(() => this._analyse(), this.analysisInterval)
  }

  stop() {
    clearInterval(this._intervalId)
    clearTimeout(this._silenceTimer)
    this._source?.disconnect()
    this._audioCtx?.close()
    this.isSpeaking = false
  }

  reset() {
    this.profiles = []
    this.currentSpeaker = null
    this._timeline = []
    this.afterTurnBoundary = false
  }

  get participants() {
    return this.profiles.map(p => p.id)
  }

  /**
   * Return the speaker who was active for the MOST time between startMs and endMs.
   * Used by MicTranscript to correctly attribute finalised speech segments.
   */
  speakerForSegment(startMs, endMs) {
    const entries = this._timeline.filter(e => e.ts >= startMs && e.ts <= endMs)
    if (entries.length === 0) return this.currentSpeaker || 'Participant 1'

    // Tally dwell time per speaker
    const dwell = {}
    for (let i = 0; i < entries.length - 1; i++) {
      const spk  = entries[i].speaker
      const dur  = entries[i + 1].ts - entries[i].ts
      dwell[spk] = (dwell[spk] || 0) + dur
    }
    // Add the last entry up to endMs
    const last = entries[entries.length - 1]
    dwell[last.speaker] = (dwell[last.speaker] || 0) + (endMs - last.ts)

    return Object.entries(dwell).sort((a, b) => b[1] - a[1])[0][0]
  }

  /** Prune old timeline entries (keep last 2 minutes) */
  _pruneTimeline() {
    const cutoff = Date.now() - 120_000
    while (this._timeline.length > 0 && this._timeline[0].ts < cutoff) {
      this._timeline.shift()
    }
  }

  /* ── Internal analysis loop ─────────────────────────────────────────────── */

  _analyse() {
    if (!this._analyser) return

    this._analyser.getFloatTimeDomainData(this._timeBuf)
    this._analyser.getFloatFrequencyData(this._freqBuf)

    const pitch    = detectPitch(this._timeBuf, this._audioCtx.sampleRate)
    const centroid = computeCentroid(this._freqBuf, this._audioCtx.sampleRate, this._analyser.fftSize)

    // Compute RMS for VAD
    let rms = 0
    for (let i = 0; i < this._timeBuf.length; i++) rms += this._timeBuf[i] ** 2
    rms = Math.sqrt(rms / this._timeBuf.length)

    if (rms > 0.012 && pitch > 0) {
      // ── Voiced frame ───────────────────────────────────────────────────────
      clearTimeout(this._silenceTimer)
      this._silenceTimer = null

      const matched = this._matchSpeaker(pitch, centroid)
      if (matched !== this.currentSpeaker) {
        this.currentSpeaker = matched
        this._timeline.push({ ts: Date.now(), speaker: matched })
        this._pruneTimeline()
        this.onSpeakerChange?.(matched)
      } else if (this._timeline.length === 0) {
        this._timeline.push({ ts: Date.now(), speaker: matched })
      }

      this.isSpeaking         = true
      this.afterTurnBoundary  = false

    } else {
      // ── Silence frame ──────────────────────────────────────────────────────
      if (this.isSpeaking && !this._silenceTimer) {
        this._silenceTimer = setTimeout(() => {
          this.isSpeaking        = false
          this.afterTurnBoundary = true  // next speech may be a different speaker
        }, this.silenceDuration)
      }
    }
  }

  _matchSpeaker(pitch, centroid) {
    // Use lower threshold right after a silence gap (turn boundary)
    const threshold = this.afterTurnBoundary
      ? this.distanceThreshold * this.newSpeakerBoost
      : this.distanceThreshold

    let bestProfile = null
    let bestDist    = Infinity

    for (const profile of this.profiles) {
      if (profile.count < this.minProfileSamples) {
        // Profile still forming — accept if features roughly match
        const d = profile.distanceTo(pitch, centroid)
        if (d < this.distanceThreshold) {
          profile.update(pitch, centroid)
          return profile.id
        }
        continue
      }

      const d = profile.distanceTo(pitch, centroid)
      if (d < bestDist) { bestDist = d; bestProfile = profile }
    }

    if (bestProfile && bestDist <= threshold) {
      bestProfile.update(pitch, centroid)
      return bestProfile.id
    }

    // New speaker
    const id = `Participant ${this.profiles.length + 1}`
    this.profiles.push(new SpeakerProfile(id, pitch, centroid))
    this.onParticipantsUpdate?.(this.participants)
    return id
  }
}
