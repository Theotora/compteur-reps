import test from 'node:test';
import assert from 'node:assert/strict';
import {
  angle3, torsoTwist, computeFeatures, mirror, learnMotion, jointModel, track,
  createRepCounter, createTracker, modelOf, PRESETS, MAX_OFF_PATH,
} from './motion.js';

const near = (a, b, tol = 0.5) => assert.ok(Math.abs(a - b) <= tol, `${a} ≉ ${b}`);
const P = (x, y, z = 0) => ({ x, y, z, visibility: 0.95 });

// A plausible standing skeleton (world coords, metres, y down like MediaPipe).
function skeleton() {
  const lm = Array.from({ length: 33 }, () => P(0, 0, 0));
  Object.assign(lm, {
    11: P(-0.2, -0.5, 0), 12: P(0.2, -0.5, 0), 13: P(-0.25, -0.2, 0.05), 14: P(0.25, -0.2, 0.05),
    15: P(-0.27, 0.05, 0.15), 16: P(0.27, 0.05, 0.15), 23: P(-0.12, 0, 0), 24: P(0.12, 0, 0),
    25: P(-0.13, 0.42, 0.06), 26: P(0.13, 0.42, 0.06), 27: P(-0.13, 0.82, 0), 28: P(0.13, 0.82, 0),
  });
  return lm;
}
function rotate(lm, yawDeg, pitchDeg) {
  const a = (yawDeg * Math.PI) / 180, b = (pitchDeg * Math.PI) / 180;
  return lm.map((p) => {
    const x1 = p.x * Math.cos(a) + p.z * Math.sin(a), z1 = -p.x * Math.sin(a) + p.z * Math.cos(a);
    const y2 = p.y * Math.cos(b) - z1 * Math.sin(b), z2 = p.y * Math.sin(b) + z1 * Math.cos(b);
    return { ...p, x: x1, y: y2, z: z2 };
  });
}

// Frames simulator: feature map oscillating between two poses (cosine), sampled at 30 fps.
function frames({ reps, from, to, repMs = 2000, noise = 0, fps = 30, offset = 0 }) {
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2;
  const out = [];
  const n = Math.round((reps * repMs * fps) / 1000);
  for (let i = 0; i <= n; i++) {
    const t = (i * 1000) / fps;
    const k = (1 - Math.cos(((t % repMs) / repMs) * 2 * Math.PI)) / 2;
    const f = {};
    for (const key of new Set([...Object.keys(from), ...Object.keys(to)])) {
      const a = from[key] ?? to[key], b = to[key] ?? from[key];
      f[key] = a + (b - a) * k + noise * rand();
    }
    out.push([f, t + offset]);
  }
  return out;
}
const run = (tracker, fr) => fr.reduce((n, [f, t]) => n + (tracker.update(f, t).rep ? 1 : 0), 0);

// ---------- geometry ----------
test('angle3: right angle and straight line in 3D', () => {
  near(angle3(P(1, 0, 0), P(0, 0, 0), P(0, 0, 1)), 90);
  near(angle3(P(0, -1, 0), P(0, 0, 0), P(0, 1, 0)), 180);
  assert.ok(Number.isNaN(angle3(P(0, 0, 0), P(0, 0, 0), P(1, 0, 0))));
});

test('torsoTwist: 0 when aligned, ±angle when shoulders rotate around the spine', () => {
  near(torsoTwist(P(-0.2, -0.5), P(0.2, -0.5), P(-0.1, 0), P(0.1, 0)), 0);
  const r = (30 * Math.PI) / 180;
  const sh = (s) => P(s * 0.2 * Math.cos(r), -0.5, -s * 0.2 * Math.sin(r));
  near(Math.abs(torsoTwist(sh(-1), sh(1), P(-0.1, 0), P(0.1, 0))), 30);
});

test('features do not depend on where the camera stands (whole-body rotation)', () => {
  const ref = computeFeatures(skeleton());
  for (const [yaw, pitch] of [[45, 0], [90, 0], [-120, 10], [0, 80]]) {
    const f = computeFeatures(rotate(skeleton(), yaw, pitch));
    for (const k of Object.keys(ref)) near(f[k], ref[k], 0.01);
  }
});

test('features: hidden joints give null, others still computed', () => {
  const lm = skeleton();
  lm[15] = { ...lm[15], visibility: 0.1 };
  const f = computeFeatures(lm);
  assert.equal(f.elbow_L, null);
  assert.equal(typeof f.knee_L, 'number');
});

test('mirror swaps sides and flips twist', () => {
  assert.deepEqual(mirror({ elbow_L: 40, elbow_R: 160, twist: 20 }), { elbow_R: 40, elbow_L: 160, twist: -20 });
});

// ---------- learning ----------
test('learn: squat photos → knees and hips are what moves', () => {
  const r = learnMotion([
    { knee_L: 172, knee_R: 170, hip_L: 175, hip_R: 174, elbow_L: 160, elbow_R: 158 },
    { knee_L: 85, knee_R: 88, hip_L: 80, hip_R: 82, elbow_L: 155, elbow_R: 160 },
  ]);
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r.model.weights).sort(), ['hip_L', 'hip_R', 'knee_L', 'knee_R']);
  assert.match(r.moves[0].label, /Genou|Hanche/);
});

test('learn: near-identical photos are rejected, missing person is located', () => {
  assert.equal(learnMotion([{ elbow_R: 150 }, { elbow_R: 140 }]).reason, 'too-similar');
  const r = learnMotion([{ elbow_R: 150 }, {}, { elbow_R: 40 }]);
  assert.equal(r.reason, 'no-person');
  assert.equal(r.index, 1);
});

// ---------- counting ----------
test('squat preset: 10 noisy reps counted exactly, half reps ignored', () => {
  const squat = PRESETS.find((p) => p.id === 'squat').model;
  const t = createTracker(squat);
  assert.equal(run(t, frames({ reps: 10, from: { knee_L: 172, knee_R: 172 }, to: { knee_L: 82, knee_R: 82 }, noise: 8 })), 10);
  const half = createTracker(squat);
  assert.equal(run(half, frames({ reps: 5, from: { knee_L: 172, knee_R: 172 }, to: { knee_L: 140, knee_R: 140 } })), 0);
});

test('curl preset: alternating arms = one rep per arm', () => {
  const curl = PRESETS.find((p) => p.id === 'curl').model;
  const t = createTracker(curl);
  // right arm 4 reps while left stays straight, then left arm 4 reps
  run(t, frames({ reps: 4, from: { elbow_R: 165, elbow_L: 165 }, to: { elbow_R: 40, elbow_L: 165 }, repMs: 1500 }));
  run(t, frames({ reps: 4, from: { elbow_L: 165, elbow_R: 165 }, to: { elbow_L: 40, elbow_R: 165 }, repMs: 1500, offset: 7000 }));
  assert.equal(t.count, 8);
});

test('curl preset: both arms together = one rep', () => {
  const t = createTracker(PRESETS.find((p) => p.id === 'curl').model);
  assert.equal(run(t, frames({ reps: 6, from: { elbow_R: 165, elbow_L: 165 }, to: { elbow_R: 40, elbow_L: 42 }, repMs: 1500, noise: 4 })), 6);
});

test('rotation exercise learned from 3 photos (left → centre → right) is counted', () => {
  const r = learnMotion([{ twist: 40, knee_L: 90, knee_R: 90 }, { twist: 0, knee_L: 90, knee_R: 90 }, { twist: -40, knee_L: 90, knee_R: 90 }]);
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r.model.weights), ['twist']);
  const t = createTracker(r.model);
  assert.equal(run(t, frames({ reps: 8, from: { twist: 42, knee_L: 90, knee_R: 90 }, to: { twist: -42, knee_L: 90, knee_R: 90 }, repMs: 1800, noise: 5 })), 8);
});

test('3 photos disambiguate the path: an L-shaped move needs the middle pose', () => {
  // Arm goes out to the side (shoulder 20→90), then the elbow bends (160→60).
  const r = learnMotion([{ shoulder_R: 20, elbow_R: 160 }, { shoulder_R: 90, elbow_R: 160 }, { shoulder_R: 90, elbow_R: 60 }]);
  const mid = track(r.model, { shoulder_R: 90, elbow_R: 160 }).normal;
  assert.equal(mid.state, 'ok');
  near(mid.dist, 0, 0.5); // exactly on the path thanks to the middle photo
  assert.ok(mid.progress > 0.3 && mid.progress < 0.45); // arc length: the elbow part is the longer one
  // With only start + end, the same pose sits far off the (straight) path
  const two = learnMotion([{ shoulder_R: 20, elbow_R: 160 }, { shoulder_R: 90, elbow_R: 60 }]);
  assert.ok(track(two.model, { shoulder_R: 90, elbow_R: 160 }).normal.dist > 20);
});

test('unilateral detection: mirror tracking only for one-sided moves', async () => {
  const { isUnilateral } = await import('./motion.js');
  assert.equal(isUnilateral(jointModel(['elbow_R'], 165, 45)), true);
  assert.equal(isUnilateral(jointModel(['knee_L', 'knee_R'], 170, 90)), false);
  assert.equal(isUnilateral(jointModel(['twist'], 40, -40)), false);
});

test('poses far from the path and hidden joints are not counted', () => {
  const squat = PRESETS.find((p) => p.id === 'squat').model;
  assert.equal(track(squat, { knee_L: 90 + MAX_OFF_PATH + 100, knee_R: 300 }).normal.state, 'off');
  assert.equal(track(squat, { knee_L: null, knee_R: null }).normal.state, 'hidden');
  const t = createTracker(squat);
  assert.equal(t.update({}, 0).state, 'hidden');
});

test('rep counter: jitter at the bottom and too-fast bounces never add reps', () => {
  const c = createRepCounter({ smoothing: 1 });
  let t = 0;
  [0, 0.8].forEach((p) => c.update(p, (t += 100)));
  for (let i = 0; i < 40; i++) c.update(i % 2 ? 0.65 : 0.9, (t += 33));
  assert.equal(c.count, 0);
  c.update(0.1, (t += 100));
  assert.equal(c.count, 1);
  c.update(0.9, (t += 50)); c.update(0.1, (t += 50));
  assert.equal(c.count, 1);
});

test('exercises saved by the previous version still work', () => {
  const m = modelOf({ jointKey: 'elbow', startAngle: 160, endAngle: 50 });
  assert.deepEqual(m, jointModel(['elbow_L', 'elbow_R'], 160, 50));
  assert.equal(modelOf({ name: 'cassé' }), null);
});
