import { PRESETS, measure, createRepCounter } from './counter.js';

const $ = (id) => document.getElementById(id);
const cv = $('cv');
const ctx = cv.getContext('2d');
const video = document.createElement('video');
video.playsInline = true;
video.muted = true;

function pref(key, fallback) {
  try { const v = localStorage.getItem(`reps.${key}`); return v == null ? fallback : v === '1'; } catch { return fallback; }
}
function savePref(key, val) {
  try { localStorage.setItem(`reps.${key}`, val ? '1' : '0'); } catch { /* storage unavailable */ }
}

const BONES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28]];

const state = {
  exKey: 'squat',
  counter: createRepCounter(PRESETS.squat),
  running: false,
  source: null, // 'camera' | 'file'
  stream: null,
  target: 10,
  voice: pref('voice', false), // off by default: the big counter is enough
  precise: pref('precise', true), // full model: more accurate joints, a bit heavier
  min: Infinity,
  max: -Infinity,
  busy: false,
  wakeLock: null,
  lastSeen: 0,
};

// ---------- Pose model (MediaPipe Pose, legacy solution API, files served locally from ./mp) ----------
let pose = null;
let poseReady = null;
function loadPose() {
  if (poseReady) return poseReady;
  if (typeof window.Pose !== 'function') return Promise.reject(new Error('Le moteur de détection ne s’est pas chargé.'));
  pose = new window.Pose({ locateFile: (f) => `mp/${f}` });
  applyModelOptions();
  pose.onResults(onResults);
  poseReady = pose.initialize();
  return poseReady;
}

function applyModelOptions() {
  pose?.setOptions({
    modelComplexity: state.precise ? 1 : 0,
    smoothLandmarks: true,
    minDetectionConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
}

// ---------- UI: exercise chips, target, voice, precision ----------
function renderChips() {
  $('chips').innerHTML = Object.entries(PRESETS)
    .map(([k, ex]) => `<button class="chip" data-k="${k}" aria-pressed="${k === state.exKey}">${ex.name}</button>`)
    .join('');
  $('hint').textContent = PRESETS[state.exKey].hint;
}
$('chips').addEventListener('click', (e) => {
  const k = e.target.closest('.chip')?.dataset.k;
  if (!k) return;
  state.exKey = k;
  state.counter = createRepCounter(PRESETS[k]);
  resetSet();
  renderChips();
});
$('minus').onclick = () => setTarget(state.target - 1);
$('plus').onclick = () => setTarget(state.target + 1);
$('reset').onclick = () => resetSet();
function renderToggles() {
  $('voice').setAttribute('aria-pressed', state.voice);
  $('voice').textContent = `Voix : ${state.voice ? 'oui' : 'non'}`;
  $('precise').setAttribute('aria-pressed', state.precise);
  $('precise').textContent = `Précision : ${state.precise ? 'haute' : 'rapide'}`;
}
$('voice').onclick = () => {
  state.voice = !state.voice;
  savePref('voice', state.voice);
  renderToggles();
};
$('precise').onclick = () => {
  state.precise = !state.precise;
  savePref('precise', state.precise);
  applyModelOptions();
  renderToggles();
};
function setTarget(n) {
  state.target = Math.max(0, Math.min(99, n));
  $('targetLbl').textContent = state.target ? `Objectif ${state.target}` : 'Sans objectif';
  renderCount(false);
}
function resetSet() {
  state.counter.reset();
  state.min = Infinity;
  state.max = -Infinity;
  renderCount(false);
}

// ---------- Feedback: voice + beep ----------
let audio = null;
function unlockAudio() {
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    audio.resume();
    if ('speechSynthesis' in window) speechSynthesis.speak(new SpeechSynthesisUtterance(' '));
  } catch { /* audio unavailable: visual count only */ }
}
function beep(freq = 880, ms = 120) {
  if (!audio) return;
  const o = audio.createOscillator(), g = audio.createGain();
  o.frequency.value = freq;
  g.gain.setValueAtTime(0.25, audio.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + ms / 1000);
  o.connect(g).connect(audio.destination);
  o.start();
  o.stop(audio.currentTime + ms / 1000);
}
function say(text) {
  if (!state.voice) return;
  if (!('speechSynthesis' in window)) return beep();
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'fr-FR';
  u.rate = 1.15;
  speechSynthesis.speak(u);
}

function renderCount(pop) {
  const n = state.counter.count;
  $('count').firstChild.nodeValue = n;
  $('of').textContent = state.target ? `sur ${state.target}` : '';
  if (pop) {
    $('count').classList.remove('pop');
    void $('count').offsetWidth;
    $('count').classList.add('pop');
  }
}
function onRep() {
  const n = state.counter.count;
  renderCount(true);
  if (state.target && n === state.target) {
    beep(660, 160); setTimeout(() => beep(990, 260), 180);
    say(`${n}. Série terminée`);
  } else say(String(n));
}

function setPill(text, kind) {
  const p = $('pill');
  p.hidden = !text;
  p.textContent = text;
  p.className = `pill ${kind || ''}`;
}
function showError(msg) {
  $('err').hidden = !msg;
  $('err').textContent = msg || '';
}

// ---------- Frame processing ----------
function onResults(res) {
  const img = res.image;
  if (cv.width !== img.width || cv.height !== img.height) { cv.width = img.width; cv.height = img.height; }
  ctx.drawImage(img, 0, 0, cv.width, cv.height);
  const lm = res.poseLandmarks;
  const ex = PRESETS[state.exKey];
  const m = measure(lm, ex);
  const t = state.source === 'file' ? video.currentTime * 1000 : performance.now();

  if (lm) drawSkeleton(lm, m ? ex.joints[m.side] : null);
  if (!m) {
    if (performance.now() - state.lastSeen > 600) setPill(lm ? 'Articulation mal visible : tourne-toi de profil' : 'Je ne te vois pas : recule, corps entier dans le cadre', 'warn');
    return;
  }
  state.lastSeen = performance.now();
  setPill(state.counter.phase === 'start' ? 'Prêt — vas-y' : 'Descente OK — remonte', 'ok');
  if (state.counter.update(m.angle, t)) onRep();
  const a = state.counter.angle;
  state.min = Math.min(state.min, a);
  state.max = Math.max(state.max, a);
  $('bar').style.height = `${Math.round(state.counter.progress() * 100)}%`;
  $('sAngle').textContent = `${Math.round(a)}°`;
  $('sSide').textContent = m.side === 'left' ? 'gauche' : 'droit';
  $('sMin').textContent = `${Math.round(state.min)}°`;
  $('sMax').textContent = `${Math.round(state.max)}°`;
}

function drawSkeleton(lm, active) {
  const W = cv.width, H = cv.height, s = Math.max(2, W / 220);
  ctx.lineCap = 'round';
  ctx.lineWidth = s;
  ctx.strokeStyle = '#f2f0eaaa';
  for (const [a, b] of BONES) {
    if ((lm[a].visibility ?? 1) < 0.4 || (lm[b].visibility ?? 1) < 0.4) continue;
    ctx.beginPath(); ctx.moveTo(lm[a].x * W, lm[a].y * H); ctx.lineTo(lm[b].x * W, lm[b].y * H); ctx.stroke();
  }
  if (!active) return;
  ctx.strokeStyle = '#ff5a1f';
  ctx.lineWidth = s * 2.2;
  ctx.beginPath();
  active.forEach((i, k) => (k ? ctx.lineTo(lm[i].x * W, lm[i].y * H) : ctx.moveTo(lm[i].x * W, lm[i].y * H)));
  ctx.stroke();
  ctx.fillStyle = '#ff5a1f';
  ctx.beginPath(); ctx.arc(lm[active[1]].x * W, lm[active[1]].y * H, s * 3.5, 0, Math.PI * 2); ctx.fill();
}

async function loop() {
  if (!state.running) return;
  if (!state.busy && video.readyState >= 2 && !video.paused) {
    state.busy = true;
    try { await pose.send({ image: video }); } catch (e) { console.error(e); }
    state.busy = false;
  }
  if (state.source === 'file' && video.ended) return stop('Vidéo terminée.');
  requestAnimationFrame(loop);
}

// ---------- Start / stop ----------
async function start(source, file) {
  showError('');
  unlockAudio();
  $('go').disabled = true;
  $('go').textContent = 'Chargement du modèle…';
  try {
    await loadPose();
    if (source === 'camera') {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('NO_CAMERA_API');
      state.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
      video.srcObject = state.stream;
      cv.classList.add('mirror');
    } else {
      video.srcObject = null;
      video.src = URL.createObjectURL(file);
      cv.classList.remove('mirror');
    }
    await video.play();
  } catch (e) {
    $('go').disabled = false;
    $('go').textContent = 'Démarrer la caméra';
    return showError(cameraMessage(e));
  }
  state.source = source;
  state.running = true;
  resetSet();
  ['count', 'gauge', 'stats'].forEach((id) => ($(id).hidden = false));
  $('empty').hidden = true;
  $('go').disabled = false;
  $('go').textContent = 'Arrêter';
  $('go').classList.add('stop');
  try { state.wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
  say(state.voice ? 'C’est parti' : '');
  loop();
}

function stop(msg) {
  state.running = false;
  state.stream?.getTracks().forEach((t) => t.stop());
  state.stream = null;
  video.pause();
  state.wakeLock?.release?.();
  $('go').textContent = 'Démarrer la caméra';
  $('go').classList.remove('stop');
  setPill(msg || `Série : ${state.counter.count} reps`, 'ok');
}

function cameraMessage(e) {
  if (e?.message === 'NO_CAMERA_API' || e?.name === 'NotAllowedError' || e?.name === 'SecurityError')
    return 'Caméra indisponible ici (permission refusée ou page intégrée). Autorise la caméra, ou ouvre la version hébergée de l’appli. En attendant, « Tester une vidéo » marche partout.';
  if (e?.name === 'NotFoundError') return 'Aucune caméra trouvée sur cet appareil.';
  return `Impossible de démarrer : ${e?.message || e}`;
}

$('go').onclick = () => (state.running ? stop() : start('camera'));
$('file').onchange = (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  if (state.running) stop();
  start('file', f);
  e.target.value = '';
};

renderChips();
renderToggles();
setTarget(10);
loadPose().catch((e) => showError(`Chargement du modèle impossible : ${e.message}`));
