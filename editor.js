// Exercise editor: name + 2 or 3 key photos (start, optional middle, end) → learned motion model.
import { computeFeatures, learnMotion } from './motion.js';
import { saveExercise } from './store.js';

const $ = (id) => document.getElementById(id);
const MAX_SIDE = 720; // photos are downscaled before analysis and storage
const SLOTS = [
  { label: 'Départ', hint: 'Requis' },
  { label: 'Milieu', hint: 'Facultatif' },
  { label: 'Arrivée', hint: 'Requis' },
];

export function initEditor({ detectImage, drawSkeleton, onDone }) {
  let current = null; // exercise being edited (null = new)
  let slots = [null, null, null]; // { canvas, pose: {lm, wlm} | null }
  let result = null;
  let pending = 0; // images being analysed

  $('slots').innerHTML = SLOTS.map((s, i) => `
    <label class="slot" id="slot${i}">
      <canvas id="slotCv${i}"></canvas>
      <span class="n">${i + 1}</span><b>${s.label}</b><small>${s.hint}</small>
      <input type="file" accept="image/*" data-i="${i}" aria-label="Photo ${s.label}">
      <button class="x" data-clear="${i}" aria-label="Retirer la photo ${s.label}" hidden>✕</button>
    </label>`).join('');

  async function open(ex) {
    current = ex;
    slots = [null, null, null];
    result = null;
    $('edTitle').textContent = ex ? 'Modifier' : 'Nouvel exercice';
    $('edName').value = ex?.name ?? '';
    SLOTS.forEach((_, i) => paint(i));
    showResult();
    if (!ex) return setTimeout(() => $('edName').focus(), 50);
    // Load the saved photos; analyse those saved by the previous version (no pose stored)
    await Promise.all((ex.images || []).map(async (blob, i) => {
      if (!blob) return;
      const canvas = await toCanvas(blob);
      slots[i] = { canvas, pose: ex.poses?.[i] ?? null };
      if (!slots[i].pose) { pending++; showResult(); slots[i].pose = await detectImage(canvas); pending--; }
    }));
    analyse();
  }

  async function toCanvas(blob) {
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const k = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * k);
      c.height = Math.round(img.naturalHeight * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      return c;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function paint(i, highlight = [], bad = false) {
    const s = slots[i], el = $(`slot${i}`), cv = $(`slotCv${i}`);
    el.classList.toggle('filled', !!s);
    el.classList.toggle('bad', bad);
    el.querySelector('.x').hidden = !s;
    if (!s) return;
    cv.width = s.canvas.width;
    cv.height = s.canvas.height;
    const ctx = cv.getContext('2d');
    ctx.drawImage(s.canvas, 0, 0);
    if (s.pose) drawSkeleton(ctx, s.pose.lm, highlight);
  }

  async function onFile(i, file) {
    if (!file) return;
    pending++;
    showResult();
    try {
      const canvas = await toCanvas(file);
      slots[i] = { canvas, pose: null };
      paint(i);
      slots[i].pose = await detectImage(canvas);
    } catch (e) {
      slots[i] = null;
      console.error(e);
    } finally {
      pending--;
    }
    analyse();
  }

  function analyse() {
    const used = [0, 1, 2].filter((i) => slots[i]);
    result = null;
    if (slots[0] && slots[2] && !pending) {
      const keyposes = used.map((i) => (slots[i].pose ? computeFeatures(slots[i].pose.wlm, slots[i].pose.lm) : {}));
      result = learnMotion(keyposes);
      if (result.reason === 'no-person') result.slot = used[result.index];
    }
    const hl = result?.ok ? Object.keys(result.model.weights) : [];
    [0, 1, 2].forEach((i) => paint(i, hl, result?.slot === i));
    showResult();
  }

  function showResult() {
    const box = $('edResult');
    let kind = '', msg = '';
    if (pending) msg = 'Analyse des photos…';
    else if (!slots[0] || !slots[2]) msg = slots[0] || slots[2] ? `Ajoute la photo d’${slots[0] ? 'arrivée' : 'départ'}.` : '';
    else if (result?.ok) {
      kind = 'ok';
      msg = `Mouvement compris${slots[1] ? ' en 3 étapes' : ''}`;
    } else if (result?.reason === 'no-person') {
      kind = 'warn';
      msg = `Je ne trouve personne sur la photo « ${SLOTS[result.slot].label} ». Prends une vraie photo, corps entier, bien éclairée.`;
    } else if (result?.reason === 'too-similar') {
      kind = 'warn';
      msg = 'Les photos se ressemblent trop. Choisis le début et la fin du mouvement, au plus loin de l’amplitude.';
    }
    box.hidden = !msg;
    box.className = `result ${kind}`;
    $('edMsg').textContent = msg;
    $('edMoves').innerHTML = result?.ok
      ? result.moves.slice(0, 4).map((m) => `<span>${m.label} ${m.from}° → ${m.to}°</span>`).join('')
      : '';
    $('edSave').disabled = !(result?.ok && $('edName').value.trim() && !pending);
  }

  const toBlob = (c) => new Promise((res) => c.toBlob(res, 'image/jpeg', 0.85));

  async function save() {
    const name = $('edName').value.trim();
    if (!name || !result?.ok) return;
    $('edSave').disabled = true;
    $('edSave').textContent = 'Enregistrement…';
    try {
      const id = current?.id ?? (crypto.randomUUID?.() || String(Date.now()));
      await saveExercise({
        id, name, v: 2,
        model: result.model,
        moves: result.moves,
        images: await Promise.all(slots.map((s) => (s ? toBlob(s.canvas) : null))),
        poses: slots.map((s) => s?.pose ?? null),
        createdAt: current?.createdAt ?? Date.now(),
      });
      onDone(id);
    } catch (e) {
      $('edResult').hidden = false;
      $('edResult').className = 'result warn';
      $('edMsg').textContent = `Enregistrement impossible : ${e.message || e}`;
    } finally {
      $('edSave').textContent = 'Enregistrer';
      showResult();
    }
  }

  $('slots').addEventListener('change', (e) => {
    const i = Number(e.target.dataset.i);
    if (Number.isInteger(i)) onFile(i, e.target.files?.[0]);
    e.target.value = '';
  });
  $('slots').addEventListener('click', (e) => {
    const c = e.target.closest('[data-clear]');
    if (!c) return;
    e.preventDefault();
    slots[Number(c.dataset.clear)] = null;
    analyse();
  });
  $('edName').addEventListener('input', showResult);
  $('edSave').onclick = save;
  $('edCancel').onclick = () => onDone(null);

  return { open };
}
