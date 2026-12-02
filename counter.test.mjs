import test from 'node:test';
import assert from 'node:assert/strict';
import { angleAt, measure, createRepCounter, PRESETS, LM } from './counter.js';

// Simulate a sequence of reps: angle oscillates between `top` and `bottom`, sampled at 30 fps.
function simulate(counter, { reps, top, bottom, repMs = 2000, noise = 0, fps = 30, seed = 1 }) {
  let rnd = seed;
  const rand = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647 - 0.5) * 2;
  const frames = Math.round((reps * repMs * fps) / 1000);
  let done = 0;
  for (let f = 0; f <= frames; f++) {
    const t = (f * 1000) / fps;
    const phase = (t % repMs) / repMs; // 0..1
    const a = top + (bottom - top) * (1 - Math.cos(phase * 2 * Math.PI)) / 2 + noise * rand();
    if (counter.update(a, t)) done++;
  }
  return done;
}

test('angleAt: right angle and straight line', () => {
  assert.equal(Math.round(angleAt({ x: 0, y: 1 }, { x: 0, y: 0 }, { x: 1, y: 0 })), 90);
  assert.equal(Math.round(angleAt({ x: -1, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 0 })), 180);
  assert.ok(Number.isNaN(angleAt({ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 0 })));
});

test('squat: counts 10 clean reps', () => {
  const c = createRepCounter(PRESETS.squat);
  assert.equal(simulate(c, { reps: 10, top: 172, bottom: 80 }), 10);
  assert.equal(c.count, 10);
});

test('squat: noisy signal (±8°) still counts exactly', () => {
  const c = createRepCounter(PRESETS.squat);
  assert.equal(simulate(c, { reps: 12, top: 172, bottom: 80, noise: 8 }), 12);
});

test('squat: half reps (not deep enough) are not counted', () => {
  const c = createRepCounter(PRESETS.squat);
  assert.equal(simulate(c, { reps: 5, top: 172, bottom: 125 }), 0);
});

test('jitter at the bottom never adds reps', () => {
  const c = createRepCounter(PRESETS.squat);
  let t = 0;
  for (const a of [170, 150, 120, 100]) c.update(a, (t += 33));
  for (let i = 0; i < 60; i++) c.update(i % 2 ? 95 : 120, (t += 33)); // shaking at the bottom
  assert.equal(c.count, 0);
  for (const a of [130, 150, 170, 170]) c.update(a, (t += 33));
  assert.equal(c.count, 1);
});

test('curl: works on the curl preset too', () => {
  const c = createRepCounter(PRESETS.curl);
  assert.equal(simulate(c, { reps: 8, top: 168, bottom: 40, repMs: 1500, noise: 6 }), 8);
});

test('increasing-angle exercise (start < end) is supported', () => {
  const c = createRepCounter({ startAngle: 60, endAngle: 160 });
  assert.equal(simulate(c, { reps: 6, top: 55, bottom: 165 }), 6);
});

test('too-fast bounce is ignored (minRepMs)', () => {
  const c = createRepCounter(PRESETS.squat, { smoothing: 1 });
  [170, 80, 170].forEach((a, i) => c.update(a, i * 100));
  [80, 170].forEach((a, i) => c.update(a, 300 + i * 100)); // 2nd rep 200ms later
  assert.equal(c.count, 1);
});

test('missing/NaN samples are skipped', () => {
  const c = createRepCounter(PRESETS.squat);
  assert.equal(c.update(null, 0), false);
  assert.equal(c.update(NaN, 33), false);
  assert.equal(c.angle, null);
});

test('measure: picks the most visible side, rejects low visibility', () => {
  const lm = Array.from({ length: 33 }, () => ({ x: 0, y: 0, visibility: 0.1 }));
  lm[LM.R_HIP] = { x: 0, y: 0, visibility: 0.9 };
  lm[LM.R_KNEE] = { x: 0, y: 1, visibility: 0.9 };
  lm[LM.R_ANKLE] = { x: 1, y: 1, visibility: 0.9 };
  const m = measure(lm, PRESETS.squat);
  assert.equal(m.side, 'right');
  assert.equal(Math.round(m.angle), 90);
  lm[LM.R_ANKLE].visibility = 0.2;
  assert.equal(measure(lm, PRESETS.squat), null);
});

// ---------- learnExercise ----------
import { learnExercise, toExercise, JOINTS } from './counter.js';

// Build a 33-landmark pose where the chosen joint vertex sits at (0.5,0.5) with the given angle.
function poseWith(angles, visibility = 0.9) {
  const lm = Array.from({ length: 33 }, (_, i) => ({ x: 0.3 + (i % 5) * 0.1, y: 0.1 + Math.floor(i / 5) * 0.12, visibility }));
  // Place each requested joint triple so its angle is exact (independent coordinates per joint, both sides).
  let ox = 0;
  for (const [key, deg] of Object.entries(angles)) {
    for (const side of ['left', 'right']) {
      const [a, b, c] = JOINTS[key][side];
      const r = (deg * Math.PI) / 180;
      ox += 1;
      lm[b] = { x: ox, y: 0, visibility };
      lm[a] = { x: ox + 1, y: 0, visibility };
      lm[c] = { x: ox + Math.cos(r), y: Math.sin(r), visibility };
    }
  }
  return lm;
}

test('learn: squat-like photos → knee is picked with its angles', () => {
  const r = learnExercise(poseWith({ knee: 170, elbow: 160 }), poseWith({ knee: 85, elbow: 150 }));
  assert.equal(r.ok, true);
  assert.equal(r.jointKey, 'knee');
  assert.equal(r.startAngle, 170);
  assert.equal(r.endAngle, 85);
});

test('learn: curl-like photos → elbow is picked', () => {
  const r = learnExercise(poseWith({ elbow: 165, knee: 175 }), poseWith({ elbow: 40, knee: 172 }));
  assert.equal(r.jointKey, 'elbow');
});

test('learn: nearly identical photos are rejected', () => {
  const r = learnExercise(poseWith({ elbow: 150 }), poseWith({ elbow: 135 }));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'too-similar');
});

test('learn: missing person is reported per image', () => {
  assert.equal(learnExercise(null, poseWith({})).reason, 'no-person-start');
  assert.equal(learnExercise(poseWith({}), undefined).reason, 'no-person-end');
});

test('learn: invisible joints are ignored', () => {
  const r = learnExercise(poseWith({ knee: 170 }, 0.2), poseWith({ knee: 80 }, 0.2));
  assert.equal(r.ok, false);
});

test('learned exercise counts reps end-to-end', () => {
  const r = learnExercise(poseWith({ shoulder: 20 }), poseWith({ shoulder: 170 })); // lateral raise: angle increases
  assert.equal(r.jointKey, 'shoulder');
  const ex = toExercise({ name: 'Élévations', ...r });
  const c = createRepCounter(ex);
  assert.equal(simulate(c, { reps: 7, top: 15, bottom: 172, noise: 5 }), 7);
});
