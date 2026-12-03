// Motion model — pure functions, no DOM. Unit-tested in motion.test.mjs.
//
// A pose is described by a few "features" (3D joint angles + torso twist), computed from
// MediaPipe world landmarks so they barely depend on where the camera stands.
// An exercise is a path through 2 or 3 key poses (start → middle → end). Each frame is
// projected on that path to get a progress 0..1; a rep is 0 → 1 → 0.

const L = { SH_L: 11, SH_R: 12, EL_L: 13, EL_R: 14, WR_L: 15, WR_R: 16, HIP_L: 23, HIP_R: 24, KN_L: 25, KN_R: 26, AN_L: 27, AN_R: 28 };

export const FEATURES = {
  elbow_L: { label: 'Coude gauche', pts: [L.SH_L, L.EL_L, L.WR_L] },
  elbow_R: { label: 'Coude droit', pts: [L.SH_R, L.EL_R, L.WR_R] },
  shoulder_L: { label: 'Épaule gauche', pts: [L.HIP_L, L.SH_L, L.EL_L] },
  shoulder_R: { label: 'Épaule droite', pts: [L.HIP_R, L.SH_R, L.EL_R] },
  hip_L: { label: 'Hanche gauche', pts: [L.SH_L, L.HIP_L, L.KN_L] },
  hip_R: { label: 'Hanche droite', pts: [L.SH_R, L.HIP_R, L.KN_R] },
  knee_L: { label: 'Genou gauche', pts: [L.HIP_L, L.KN_L, L.AN_L] },
  knee_R: { label: 'Genou droit', pts: [L.HIP_R, L.KN_R, L.AN_R] },
  twist: { label: 'Rotation du buste', pts: [L.SH_L, L.SH_R, L.HIP_L, L.HIP_R] },
};
const MIRROR = { elbow_L: 'elbow_R', elbow_R: 'elbow_L', shoulder_L: 'shoulder_R', shoulder_R: 'shoulder_L', hip_L: 'hip_R', hip_R: 'hip_L', knee_L: 'knee_R', knee_R: 'knee_L', twist: 'twist' };

export const MIN_VISIBILITY = 0.5;
export const MIN_RANGE = 15; // a feature must move at least this much between key poses to be used
export const MIN_MOTION = 30; // the main feature must move at least this much, or the photos are too similar
export const MAX_OFF_PATH = 50; // RMS degrees: further than this from the path, the frame is ignored

// ---------- geometry ----------
const sub = (a, b) => [a.x - b.x, a.y - b.y, (a.z ?? 0) - (b.z ?? 0)];
const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
const cross = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
const norm = (u) => Math.hypot(u[0], u[1], u[2]);
const deg = (r) => (r * 180) / Math.PI;

/** Angle (degrees) at b formed by a-b-c, in 3D. NaN if degenerate. */
export function angle3(a, b, c) {
  const u = sub(a, b), v = sub(c, b);
  const n = norm(u) * norm(v);
  if (!n) return NaN;
  return deg(Math.acos(Math.min(1, Math.max(-1, dot(u, v) / n))));
}

/** Signed rotation (degrees) of the shoulder line vs the hip line, around the spine. View-independent. */
export function torsoTwist(shL, shR, hipL, hipR) {
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: ((a.z ?? 0) + (b.z ?? 0)) / 2 });
  const spine = sub(mid(shL, shR), mid(hipL, hipR));
  const ns = norm(spine);
  if (!ns) return NaN;
  const axis = spine.map((c) => c / ns);
  const flat = (v) => { const d = dot(v, axis); return [v[0] - d * axis[0], v[1] - d * axis[1], v[2] - d * axis[2]]; };
  const s = flat(sub(shR, shL)), h = flat(sub(hipR, hipL));
  if (!norm(s) || !norm(h)) return NaN;
  return deg(Math.atan2(dot(cross(h, s), axis), dot(h, s)));
}

/**
 * Features of one pose. `world` = 3D landmarks (metres), `screen` = 2D landmarks carrying visibility.
 * Returns { key: degrees | null } — null when a joint is not visible enough.
 */
export function computeFeatures(world, screen, minVisibility = MIN_VISIBILITY) {
  const out = {};
  if (!world) return out;
  const vis = (i) => screen?.[i]?.visibility ?? world[i]?.visibility ?? 1;
  for (const [key, f] of Object.entries(FEATURES)) {
    const pts = f.pts.map((i) => world[i]);
    if (pts.some((p) => !p) || Math.min(...f.pts.map(vis)) < minVisibility) { out[key] = null; continue; }
    const v = key === 'twist' ? torsoTwist(...pts) : angle3(...pts);
    out[key] = Number.isNaN(v) ? null : v;
  }
  return out;
}

/** Swap left/right features (the move is done with the other arm/leg, or seen mirrored). */
export function mirror(f) {
  const out = {};
  for (const [k, v] of Object.entries(f)) out[MIRROR[k] ?? k] = k === 'twist' && v != null ? -v : v;
  return out;
}

// ---------- learning ----------
/**
 * Learn an exercise from 2 or 3 key poses (feature maps): start, [middle], end.
 * Returns { ok: true, model, moves } or { ok: false, reason }.
 * reason: 'no-person' (with index) | 'too-similar'
 */
export function learnMotion(keyposes) {
  const missing = keyposes.findIndex((k) => !k || Object.values(k).every((v) => v == null));
  if (missing >= 0) return { ok: false, reason: 'no-person', index: missing };
  const weights = {};
  const moves = [];
  for (const key of Object.keys(FEATURES)) {
    const vals = keyposes.map((k) => k[key]);
    if (vals.some((v) => v == null)) continue;
    const range = Math.max(...vals) - Math.min(...vals);
    if (range < MIN_RANGE) continue;
    weights[key] = range;
    moves.push({ key, label: FEATURES[key].label, from: Math.round(vals[0]), to: Math.round(vals[vals.length - 1]), range: Math.round(range) });
  }
  moves.sort((a, b) => b.range - a.range);
  if (!moves.length || moves[0].range < MIN_MOTION) return { ok: false, reason: 'too-similar', moves };
  const keyframes = keyposes.map((k) => Object.fromEntries(Object.keys(weights).map((key) => [key, k[key]])));
  return { ok: true, model: { keyframes, weights }, moves };
}

/** Model for a single joint going from `from` to `to` degrees (presets, old saved exercises). */
export function jointModel(keys, from, to) {
  return {
    keyframes: [Object.fromEntries(keys.map((k) => [k, from])), Object.fromEntries(keys.map((k) => [k, to]))],
    weights: Object.fromEntries(keys.map((k) => [k, Math.abs(to - from)])),
  };
}

// ---------- tracking ----------
/** Project a pose on the path. Returns { progress 0..1, dist RMS°, coverage } or null if not enough is visible. */
function project(model, f, minCoverage) {
  const keys = Object.keys(model.weights);
  const total = keys.reduce((s, k) => s + model.weights[k], 0);
  const valid = keys.filter((k) => f[k] != null);
  const wsum = valid.reduce((s, k) => s + model.weights[k], 0);
  const coverage = total ? wsum / total : 0;
  if (!valid.length || coverage < minCoverage) return null;
  const w = (k) => model.weights[k] / wsum;
  const kf = model.keyframes;
  const lens = [];
  for (let i = 0; i < kf.length - 1; i++) lens.push(Math.sqrt(keys.reduce((s, k) => s + (model.weights[k] / total) * (kf[i + 1][k] - kf[i][k]) ** 2, 0)));
  const totalLen = lens.reduce((a, b) => a + b, 0) || 1;
  let best = null;
  let cum = 0;
  for (let i = 0; i < kf.length - 1; i++) {
    const a = kf[i], b = kf[i + 1];
    let num = 0, den = 0;
    for (const k of valid) { const v = b[k] - a[k]; num += w(k) * (f[k] - a[k]) * v; den += w(k) * v * v; }
    const t = den ? Math.min(1, Math.max(0, num / den)) : 0;
    let d2 = 0;
    for (const k of valid) d2 += w(k) * (f[k] - a[k] - t * (b[k] - a[k])) ** 2;
    if (!best || d2 < best.d2) best = { d2, progress: (cum + t * lens[i]) / totalLen };
    cum += lens[i];
  }
  return { progress: best.progress, dist: Math.sqrt(best.d2), coverage };
}

function judge(r) {
  if (!r) return { state: 'hidden' };
  if (r.dist > MAX_OFF_PATH) return { state: 'off', dist: r.dist };
  return { state: 'ok', ...r };
}

/** Match a pose as-is and mirrored (the move can be done with the other arm/leg, or seen from the other side). */
export function track(model, f, { minCoverage = 0.6 } = {}) {
  return { normal: judge(project(model, f, minCoverage)), mirrored: judge(project(model, mirror(f), minCoverage)) };
}

// ---------- counting ----------
/**
 * Hysteresis on progress: a rep is counted when progress went above `high` then back below `low`.
 * Jitter around one threshold can never count a rep.
 */
export function createRepCounter({ low = 0.3, high = 0.7, smoothing = 0.5, minRepMs = 500 } = {}) {
  let count = 0, phase = 'start', smoothed = null, lastRepAt = -Infinity;
  return {
    /** Feed progress (0..1) at time t (ms). Returns true when a rep was just completed. */
    update(p, timeMs) {
      if (p == null || Number.isNaN(p)) return false;
      smoothed = smoothed == null ? p : smoothed + (p - smoothed) * smoothing;
      if (phase === 'start' && smoothed >= high) phase = 'end';
      else if (phase === 'end' && smoothed <= low) {
        phase = 'start';
        if (timeMs - lastRepAt >= minRepMs) { count += 1; lastRepAt = timeMs; return true; }
      }
      return false;
    },
    get count() { return count; },
    get phase() { return phase; },
    get progress() { return smoothed ?? 0; },
    reset() { count = 0; phase = 'start'; smoothed = null; lastRepAt = -Infinity; },
  };
}

/** One arm/leg only (e.g. curl with the right arm): then the other side must be tracked too. */
export function isUnilateral(model) {
  const keys = Object.keys(model.weights);
  return keys.some((k) => /_[LR]$/.test(k) && !keys.includes(MIRROR[k]));
}

/**
 * Full pipeline for one exercise: features → progress → reps.
 * One-sided exercises are also tracked mirrored, each side counted separately (alternating curls = one rep per arm);
 * reps finishing within `mergeMs` of each other are merged (both arms together = one rep).
 */
export function createTracker(model, { mergeMs = 700, ...opts } = {}) {
  const counters = { normal: createRepCounter(opts), mirrored: createRepCounter(opts) };
  const sides = isUnilateral(model) ? ['normal', 'mirrored'] : ['normal'];
  let count = 0, lastRepAt = -Infinity;
  return {
    update(features, timeMs) {
      const res = track(model, features);
      let rep = false;
      for (const side of sides) {
        const r = res[side];
        if (r.state === 'ok' && counters[side].update(r.progress, timeMs) && timeMs - lastRepAt >= mergeMs) {
          count += 1; lastRepAt = timeMs; rep = true;
        }
      }
      const ok = sides.filter((k) => res[k].state === 'ok');
      const state = ok.length ? 'ok' : sides.some((k) => res[k].state === 'off') ? 'off' : 'hidden';
      const progress = ok.length ? Math.max(...ok.map((k) => counters[k].progress)) : null;
      const phase = ok.some((k) => counters[k].phase === 'end') ? 'end' : 'start';
      return { rep, state, progress, phase };
    },
    get count() { return count; },
    reset() { count = 0; lastRepAt = -Infinity; counters.normal.reset(); counters.mirrored.reset(); },
  };
}

// ---------- exercises ----------
export const PRESETS = [
  { id: 'squat', name: 'Squat', preset: true, model: jointModel(['knee_L', 'knee_R'], 170, 90), summary: 'Genoux 170° → 90°' },
  { id: 'curl', name: 'Curl biceps', preset: true, model: jointModel(['elbow_R'], 165, 45), summary: 'Coude 165° → 45° · un bras ou les deux' },
  { id: 'pushup', name: 'Pompes', preset: true, model: jointModel(['elbow_L', 'elbow_R'], 165, 80), summary: 'Coudes 165° → 80°' },
];

const OLD_JOINT = { elbow: 'elbow', knee: 'knee', hip: 'hip', shoulder: 'shoulder' };
/** Runtime model of a stored exercise (handles exercises saved by the previous version). */
export function modelOf(ex) {
  if (ex.model) return ex.model;
  if (ex.jointKey && OLD_JOINT[ex.jointKey]) return jointModel([`${ex.jointKey}_L`, `${ex.jointKey}_R`], ex.startAngle, ex.endAngle);
  return null;
}
