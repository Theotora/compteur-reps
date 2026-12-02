// Rep counting logic — pure functions, no DOM, unit-tested in counter.test.mjs.
// A rep = going from the START position to the END position and back to START.

// MediaPipe Pose landmark indices
export const LM = {
  L_SHOULDER: 11, R_SHOULDER: 12, L_ELBOW: 13, R_ELBOW: 14,
  L_WRIST: 15, R_WRIST: 16, L_HIP: 23, R_HIP: 24,
  L_KNEE: 25, R_KNEE: 26, L_ANKLE: 27, R_ANKLE: 28,
};

// Exercise = which joint angle to watch + its angle at start and end position.
// Step 2 ("mode apprentissage") will generate these objects from 2 photos.
export const PRESETS = {
  squat: {
    name: 'Squat',
    joints: { left: [LM.L_HIP, LM.L_KNEE, LM.L_ANKLE], right: [LM.R_HIP, LM.R_KNEE, LM.R_ANKLE] },
    startAngle: 170, endAngle: 90,
    hint: 'De profil, corps entier visible. Short ou pantalon ajusté : genoux bien repérés',
  },
  curl: {
    name: 'Curl biceps',
    joints: { left: [LM.L_SHOULDER, LM.L_ELBOW, LM.L_WRIST], right: [LM.R_SHOULDER, LM.R_ELBOW, LM.R_WRIST] },
    startAngle: 165, endAngle: 45,
    hint: 'De profil, bras qui travaille côté caméra',
  },
  pushup: {
    name: 'Pompes',
    joints: { left: [LM.L_SHOULDER, LM.L_ELBOW, LM.L_WRIST], right: [LM.R_SHOULDER, LM.R_ELBOW, LM.R_WRIST] },
    startAngle: 165, endAngle: 80,
    hint: 'De profil, téléphone posé au sol à 2 m',
  },
};

/** Angle in degrees at point b, formed by a-b-c (2D, image coordinates). */
export function angleAt(a, b, c) {
  const v1x = a.x - b.x, v1y = a.y - b.y;
  const v2x = c.x - b.x, v2y = c.y - b.y;
  const n = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y);
  if (n === 0) return NaN;
  const cos = Math.min(1, Math.max(-1, (v1x * v2x + v1y * v2y) / n));
  return (Math.acos(cos) * 180) / Math.PI;
}

/** Pick the body side whose 3 landmarks are the most visible. Returns {side, angle, visibility} or null. */
export function measure(landmarks, exercise, minVisibility = 0.5) {
  if (!landmarks) return null;
  let best = null;
  for (const side of ['left', 'right']) {
    const pts = exercise.joints[side].map((i) => landmarks[i]);
    if (pts.some((p) => !p)) continue;
    const vis = Math.min(...pts.map((p) => p.visibility ?? 1));
    if (!best || vis > best.visibility) best = { side, visibility: vis, angle: angleAt(...pts) };
  }
  if (!best || best.visibility < minVisibility || Number.isNaN(best.angle)) return null;
  return best;
}

/**
 * Hysteresis state machine. Thresholds sit at `margin` of the way between start and end,
 * so jitter around one threshold can never count a rep.
 * Works whether the angle decreases (squat) or increases between start and end.
 */
export function createRepCounter(exercise, { margin = 0.3, smoothing = 0.5, minRepMs = 500 } = {}) {
  const { startAngle, endAngle } = exercise;
  const span = endAngle - startAngle;
  const nearStart = startAngle + span * margin; // must come back past this to finish a rep
  const nearEnd = endAngle - span * margin; // must go past this to reach the bottom
  const dir = Math.sign(span); // -1: angle decreases towards end
  const pastEnd = (a) => (dir < 0 ? a <= nearEnd : a >= nearEnd);
  const backToStart = (a) => (dir < 0 ? a >= nearStart : a <= nearStart);

  let count = 0;
  let phase = 'start'; // 'start' | 'end'
  let smoothed = null;
  let lastRepAt = -Infinity;

  return {
    /** Feed one angle sample. Returns true when a rep was just completed. */
    update(angle, timeMs) {
      if (angle == null || Number.isNaN(angle)) return false;
      smoothed = smoothed == null ? angle : smoothed + (angle - smoothed) * smoothing;
      if (phase === 'start' && pastEnd(smoothed)) phase = 'end';
      else if (phase === 'end' && backToStart(smoothed)) {
        phase = 'start';
        if (timeMs - lastRepAt >= minRepMs) {
          count += 1;
          lastRepAt = timeMs;
          return true;
        }
      }
      return false;
    },
    /** 0 = start position, 1 = end position (for the progress gauge). */
    progress() {
      if (smoothed == null) return 0;
      return Math.min(1, Math.max(0, (smoothed - startAngle) / span));
    },
    get count() { return count; },
    get phase() { return phase; },
    get angle() { return smoothed; },
    reset() { count = 0; phase = 'start'; smoothed = null; lastRepAt = -Infinity; },
  };
}

// ---------- Learning an exercise from 2 poses (start / end) ----------
// Candidate joints the app can track. Each one is measured on both sides; `measure` keeps the most visible.
export const JOINTS = {
  elbow: { label: 'Coude', left: [LM.L_SHOULDER, LM.L_ELBOW, LM.L_WRIST], right: [LM.R_SHOULDER, LM.R_ELBOW, LM.R_WRIST] },
  knee: { label: 'Genou', left: [LM.L_HIP, LM.L_KNEE, LM.L_ANKLE], right: [LM.R_HIP, LM.R_KNEE, LM.R_ANKLE] },
  hip: { label: 'Hanche', left: [LM.L_SHOULDER, LM.L_HIP, LM.L_KNEE], right: [LM.R_SHOULDER, LM.R_HIP, LM.R_KNEE] },
  shoulder: { label: 'Épaule', left: [LM.L_HIP, LM.L_SHOULDER, LM.L_ELBOW], right: [LM.R_HIP, LM.R_SHOULDER, LM.R_ELBOW] },
};

export const MIN_LEARN_DELTA = 35; // degrees: below this the two images are too similar to count reliably

/**
 * Compare the start and end poses and pick the joint whose angle changes the most.
 * Returns { ok: true, jointKey, startAngle, endAngle, delta, ranking } or { ok: false, reason, ranking }.
 * reason: 'no-person-start' | 'no-person-end' | 'too-similar'
 */
export function learnExercise(startLm, endLm, minVisibility = 0.5) {
  if (!startLm) return { ok: false, reason: 'no-person-start', ranking: [] };
  if (!endLm) return { ok: false, reason: 'no-person-end', ranking: [] };
  const ranking = [];
  for (const [jointKey, j] of Object.entries(JOINTS)) {
    for (const side of ['left', 'right']) {
      const a = measureSide(startLm, j[side], minVisibility);
      const b = measureSide(endLm, j[side], minVisibility);
      if (a == null || b == null) continue;
      ranking.push({ jointKey, side, startAngle: a, endAngle: b, delta: Math.abs(b - a) });
    }
  }
  ranking.sort((x, y) => y.delta - x.delta);
  const best = ranking[0];
  if (!best || best.delta < MIN_LEARN_DELTA) return { ok: false, reason: 'too-similar', ranking };
  return { ok: true, jointKey: best.jointKey, startAngle: Math.round(best.startAngle), endAngle: Math.round(best.endAngle), delta: Math.round(best.delta), ranking };
}

function measureSide(lm, idx, minVisibility) {
  const pts = idx.map((i) => lm[i]);
  if (pts.some((p) => !p || (p.visibility ?? 1) < minVisibility)) return null;
  const a = angleAt(...pts);
  return Number.isNaN(a) ? null : a;
}

/** Build a runtime exercise object (same shape as PRESETS) from a stored custom exercise. */
export function toExercise(custom) {
  const j = JOINTS[custom.jointKey];
  return {
    name: custom.name,
    joints: { left: j.left, right: j.right },
    startAngle: custom.startAngle,
    endAngle: custom.endAngle,
    hint: `${j.label} suivi : ${custom.startAngle}° → ${custom.endAngle}°`,
    custom: true,
  };
}
