import { PRESETS, FEATURES, computeFeatures, createTracker, modelOf } from './motion.js';
import { listExercises, saveExercise, deleteExercise } from './store.js';
import { initEditor } from './editor.js';

const $ = (id) => document.getElementById(id);
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const BONES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28]];
const ARC = 276.5; // circumference of the progress ring (r = 44)

const state = { customs: [], ex: null, tracker: null, target: 10, running: false, stream: null, busy: false, capture: null, lastSeen: 0, urls: [] };

// ---------- Pose model (MediaPipe Pose, files bundled in ./mp, full model) ----------
let pose = null, poseReady = null;
function loadPose() {
  if (poseReady) return poseReady;
  if (typeof window.Pose !== 'function') return Promise.reject(new Error('Le moteur de détection ne s’est pas chargé.'));
  pose = new window.Pose({ locateFile: (f) => `mp/${f}` });
  liveOptions();
  pose.onResults(onResults);
  poseReady = pose.initialize();
  return poseReady;
}
const liveOptions = () => pose.setOptions({ modelComplexity: 1, smoothLandmarks: true, minDetectionConfidence: 0.6, minTrackingConfidence: 0.6 });

/** Still image → { lm, wlm } or null. Used by the editor. */
async function detectImage(canvas) {
  await loadPose();
  pose.reset();
  pose.setOptions({ modelComplexity: 1, smoothLandmarks: false, minDetectionConfidence: 0.5, minTrackingConfidence: 0.5 });
  state.capture = { res: null };
  try {
    await pose.send({ image: canvas });
    await pose.send({ image: canvas }); // 2nd pass refines landmarks from the 1st detection
    const r = state.capture.res;
    const plain = (l) => l.map(({ x, y, z, visibility }) => ({ x, y, z, visibility })); // storable copy
    return r?.poseLandmarks && r?.poseWorldLandmarks ? { lm: plain(r.poseLandmarks), wlm: plain(r.poseWorldLandmarks) } : null;
  } finally {
    state.capture = null;
    pose.reset();
    liveOptions();
  }
}

function drawSkeleton(ctx, lm, highlightKeys = []) {
  const W = ctx.canvas.width, H = ctx.canvas.height, s = Math.max(2, W / 200);
  const ok = (i) => (lm[i]?.visibility ?? 1) >= 0.5;
  const P = (i) => [lm[i].x * W, lm[i].y * H];
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.lineWidth = s;
  ctx.strokeStyle = '#ffffffaa';
  for (const [a, b] of BONES) if (ok(a) && ok(b)) { ctx.beginPath(); ctx.moveTo(...P(a)); ctx.lineTo(...P(b)); ctx.stroke(); }
  ctx.strokeStyle = ctx.fillStyle = '#ff6b3d';
  ctx.lineWidth = s * 2.2;
  for (const k of highlightKeys) {
    const pts = FEATURES[k]?.pts;
    if (!pts || k === 'twist' || !pts.every(ok)) continue;
    ctx.beginPath(); pts.forEach((i, n) => (n ? ctx.lineTo(...P(i)) : ctx.moveTo(...P(i)))); ctx.stroke();
    ctx.beginPath(); ctx.arc(...P(pts[1]), s * 3.2, 0, Math.PI * 2); ctx.fill();
  }
  if (highlightKeys.includes('twist') && [11, 12, 23, 24].every(ok)) {
    for (const [a, b] of [[11, 12], [23, 24]]) { ctx.beginPath(); ctx.moveTo(...P(a)); ctx.lineTo(...P(b)); ctx.stroke(); }
  }
}

// ---------- Navigation (history-based: Android back button works) ----------
function show(screen) {
  for (const id of ['home', 'session', 'editor']) $(id).hidden = id !== screen;
  if (screen !== 'session' && state.running) stop();
  window.scrollTo(0, 0);
}
function go(screen) { history.pushState({ screen }, ''); show(screen); }
window.addEventListener('popstate', (e) => {
  if (!$('scrim').hidden) return closeSheet();
  show(e.state?.screen || 'home');
});
history.replaceState({ screen: 'home' }, '');

// ---------- Library ----------
const exById = (id) => PRESETS.find((p) => p.id === id) || state.customs.find((c) => c.id === id);
function summaryOf(ex) {
  if (ex.preset) return ex.summary;
  const n = ex.images.filter(Boolean).length;
  const main = ex.moves?.[0]?.label || (ex.jointKey ? { elbow: 'Coude', knee: 'Genou', hip: 'Hanche', shoulder: 'Épaule' }[ex.jointKey] : 'Mouvement');
  return `${main} · ${n} photo${n > 1 ? 's' : ''}`;
}
function renderLibrary() {
  state.urls.forEach(URL.revokeObjectURL);
  state.urls = [];
  const thumb = (ex) => {
    const img = ex.images?.find(Boolean);
    if (!img) return `<span class="thumb" aria-hidden="true">${esc(ex.name.slice(0, 2).toUpperCase())}</span>`;
    const u = URL.createObjectURL(img); state.urls.push(u);
    return `<span class="thumb" style="background-image:url('${u}')" aria-hidden="true"></span>`;
  };
  const row = (ex, more) => `<div class="row" data-id="${esc(ex.id)}">
      <button class="rowmain" data-open="${esc(ex.id)}">${thumb(ex)}
        <span class="rowtxt"><b>${esc(ex.name)}</b><small>${esc(summaryOf(ex))}</small></span></button>
      ${more ? `<button class="more" data-more="${esc(ex.id)}" aria-label="Options pour ${esc(ex.name)}"><svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg></button>` : ''}
    </div>`;
  $('mine').innerHTML = state.customs.length
    ? state.customs.map((c) => row(c, true)).join('')
    : '<div class="empty"><b>Aucun exercice perso</b>Crée-en un avec 2 ou 3 photos : départ, milieu, arrivée.</div>';
  $('presets').innerHTML = PRESETS.map((p) => row(p, false)).join('');
}
async function refresh() { state.customs = await listExercises(); renderLibrary(); }

$('home').addEventListener('click', (e) => {
  const open = e.target.closest('[data-open]')?.dataset.open;
  const more = e.target.closest('[data-more]')?.dataset.more;
  if (more) return actions(exById(more));
  if (open) openSession(exById(open));
});
$('newEx').onclick = () => { editor.open(null); go('editor'); };

// ---------- Bottom sheets: actions, rename, delete ----------
let sheetPushed = false;
function openSheet(html, bind) {
  $('sheet').innerHTML = `<div class="grab"></div>${html}`;
  $('scrim').hidden = false;
  if (!sheetPushed) { history.pushState({ screen: 'home', sheet: true }, ''); sheetPushed = true; }
  bind?.($('sheet'));
  $('sheet').querySelector('input, button.act')?.focus();
}
function closeSheet(fromCode) {
  $('scrim').hidden = true;
  if (sheetPushed) { sheetPushed = false; if (fromCode) history.back(); }
}
$('scrim').addEventListener('click', (e) => { if (e.target === $('scrim')) closeSheet(true); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('scrim').hidden) closeSheet(true); });

function actions(ex) {
  openSheet(`<h3>${esc(ex.name)}</h3>
    <button class="act" data-a="rename">Renommer</button>
    <button class="act" data-a="edit">Modifier les photos</button>
    <button class="act danger" data-a="delete">Supprimer</button>
    <button class="act plain" data-a="close">Fermer</button>`, (s) => {
    s.onclick = (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'close') closeSheet(true);
      if (a === 'rename') rename(ex);
      if (a === 'delete') confirmDelete(ex);
      if (a === 'edit') {
        // Replace the sheet's history entry by the editor (no async back() racing a push)
        $('scrim').hidden = true; sheetPushed = false;
        history.replaceState({ screen: 'editor' }, '');
        editor.open(ex); show('editor');
      }
    };
  });
}
function rename(ex) {
  openSheet(`<h3>Renommer</h3>
    <label class="field">Nouveau nom<input id="rnInput" type="text" maxlength="40" autocomplete="off"></label>
    <button class="act primary" data-a="ok">Enregistrer</button>
    <button class="act plain" data-a="close">Annuler</button>`, (s) => {
    const input = s.querySelector('#rnInput');
    input.value = ex.name;
    const ok = async () => {
      const name = input.value.trim();
      if (!name) return input.focus();
      await saveExercise({ ...ex, name });
      closeSheet(true);
      refresh();
    };
    input.onkeydown = (e) => e.key === 'Enter' && ok();
    s.onclick = (e) => { const a = e.target.closest('[data-a]')?.dataset.a; if (a === 'ok') ok(); if (a === 'close') closeSheet(true); };
    setTimeout(() => { input.focus(); input.select(); }, 50);
  });
}
function confirmDelete(ex) {
  openSheet(`<h3>Supprimer « ${esc(ex.name)} » ?</h3><p>L’exercice et ses photos seront effacés de ce téléphone.</p>
    <button class="act primary" data-a="ok" style="background:#ff5a4a">Supprimer</button>
    <button class="act plain" data-a="close">Annuler</button>`, (s) => {
    s.onclick = async (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'close') closeSheet(true);
      if (a === 'ok') { await deleteExercise(ex.id); closeSheet(true); refresh(); }
    };
  });
}

// ---------- Session ----------
const cv = $('cv'), ctx = cv.getContext('2d');
const video = document.createElement('video');
video.playsInline = true; video.muted = true;

function openSession(ex) {
  const model = modelOf(ex);
  if (!model) return;
  state.ex = { ...ex, model, highlight: Object.keys(model.weights) };
  state.tracker = createTracker(model);
  $('exName').textContent = ex.name;
  $('refs').innerHTML = (ex.images || []).filter(Boolean).map((b) => {
    const u = URL.createObjectURL(b); state.urls.push(u);
    return `<img src="${u}" alt="">`;
  }).join('');
  ctx.clearRect(0, 0, cv.width, cv.height);
  $('intro').hidden = false; $('err').hidden = true; $('pill').hidden = true;
  renderCount(false); setProgress(0);
  go('session');
}
$('back').onclick = () => history.back();

function setTarget(n) { state.target = Math.max(0, Math.min(99, n)); $('target').textContent = state.target || '∞'; renderCount(false); }
$('minus').onclick = () => setTarget(state.target - 1);
$('plus').onclick = () => setTarget(state.target + 1);
$('reset').onclick = () => { state.tracker?.reset(); renderCount(false); setProgress(0); };

function renderCount(pop) {
  const n = state.tracker?.count ?? 0;
  $('count').textContent = n;
  $('of').textContent = state.target ? `sur ${state.target}` : '';
  $('ring').classList.toggle('done', !!state.target && n >= state.target);
  if (pop) { $('ring').classList.remove('pop'); void $('ring').offsetWidth; $('ring').classList.add('pop'); }
}
const setProgress = (p) => { $('arc').style.strokeDashoffset = String(ARC * (1 - p)); };
function setPill(text, kind) { $('pill').hidden = !text; $('pill').textContent = text; $('pill').className = `pill ${kind || ''}`; }

let audio = null;
function beep(freq, ms, delay = 0) {
  if (!audio) return;
  const t0 = audio.currentTime + delay, o = audio.createOscillator(), g = audio.createGain();
  o.frequency.value = freq;
  g.gain.setValueAtTime(0.3, t0); g.gain.exponentialRampToValueAtTime(0.001, t0 + ms / 1000);
  o.connect(g).connect(audio.destination); o.start(t0); o.stop(t0 + ms / 1000);
}

function onResults(res) {
  if (state.capture) { state.capture.res = res; return; }
  if (!state.running) return;
  const img = res.image;
  if (cv.width !== img.width || cv.height !== img.height) { cv.width = img.width; cv.height = img.height; }
  ctx.drawImage(img, 0, 0, cv.width, cv.height);
  if (res.poseLandmarks) drawSkeleton(ctx, res.poseLandmarks, state.ex.highlight);
  const r = state.tracker.update(computeFeatures(res.poseWorldLandmarks, res.poseLandmarks), performance.now());
  if (r.rep) {
    renderCount(true);
    if (state.target && state.tracker.count === state.target) { beep(660, 160); beep(990, 260, 0.18); }
  }
  if (r.state === 'ok') {
    state.lastSeen = performance.now();
    setProgress(r.progress);
    setPill(r.phase === 'start' ? 'Je te vois — vas-y' : 'Bien — reviens en position de départ', 'ok');
  } else if (performance.now() - state.lastSeen > 700) {
    setPill(r.state === 'off' ? 'Position inattendue : place-toi comme sur les photos' : 'Je te vois mal : recule, corps entier dans le cadre', 'warn');
  }
}

async function loop() {
  if (!state.running) return;
  if (!state.busy && video.readyState >= 2) {
    state.busy = true;
    try { await pose.send({ image: video }); } catch (e) { console.error(e); }
    state.busy = false;
  }
  requestAnimationFrame(loop);
}

async function start() {
  $('err').hidden = true;
  try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); } catch { /* no sound */ }
  $('go').disabled = true;
  setPill('Démarrage…');
  try {
    await loadPose();
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error(), { name: 'NotAllowedError' });
    state.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    video.srcObject = state.stream;
    await video.play();
  } catch (e) {
    $('go').disabled = false;
    setPill('');
    $('err').hidden = false;
    $('err').textContent = e?.name === 'NotAllowedError' || e?.name === 'SecurityError'
      ? 'Accès à la caméra refusé. Autorise-le dans les réglages Android de l’appli Reps, puis réessaie.'
      : e?.name === 'NotFoundError' ? 'Aucune caméra trouvée.' : `Impossible de démarrer : ${e?.message || e}`;
    return;
  }
  cv.classList.add('mirror');
  state.running = true; state.lastSeen = performance.now();
  $('intro').hidden = true;
  $('go').disabled = false; $('go').classList.add('stop'); $('go').setAttribute('aria-label', 'Arrêter');
  loop();
}
function stop() {
  state.running = false;
  state.stream?.getTracks().forEach((t) => t.stop());
  state.stream = null;
  $('go').classList.remove('stop'); $('go').setAttribute('aria-label', 'Démarrer');
  setPill(`Série terminée : ${state.tracker?.count ?? 0} reps`, 'ok');
}
$('go').onclick = () => (state.running ? stop() : start());

// ---------- Editor ----------
const editor = initEditor({
  detectImage,
  drawSkeleton,
  onDone: async (savedId) => {
    history.back(); // leave the editor
    if (savedId) await refresh();
  },
});

setTarget(10);
refresh();
loadPose().catch((e) => console.error(e)); // warm up the model while browsing the library
