// "Nouvel exercice" sheet: name + 2 images (start / end) → the app learns which joint moves and its angles.
import { learnExercise, JOINTS, MIN_LEARN_DELTA } from './counter.js';
import { saveExercise } from './store.js';

const $ = (id) => document.getElementById(id);
const MAX_SIDE = 720; // images are downscaled before analysis and storage
const DEFAULTS = { elbow: [165, 45], knee: [170, 90], hip: [170, 80], shoulder: [20, 160] };
const REASONS = {
  'no-person-start': 'Aucune personne détectée sur l’image de départ. Prends une vraie photo, corps entier, bien éclairée.',
  'no-person-end': 'Aucune personne détectée sur l’image d’arrivée. Prends une vraie photo, corps entier, bien éclairée.',
  'too-similar': `Les deux positions se ressemblent trop (moins de ${MIN_LEARN_DELTA}° d’écart). Choisis le point le plus haut et le plus bas du mouvement.`,
};

export function initLearn({ detectImage, drawSkeleton, onSaved }) {
  const slots = { start: null, end: null }; // { canvas, lm }
  let busy = false;

  $('lJoint').innerHTML = Object.entries(JOINTS).map(([k, j]) => `<option value="${k}">${j.label}</option>`).join('');

  function open() {
    slots.start = slots.end = null;
    $('lName').value = '';
    ['start', 'end'].forEach((k) => {
      const cv = $(`lCv_${k}`);
      cv.width = cv.height = 0;
      $(`lSlot_${k}`).classList.remove('filled');
    });
    setManual('knee', ...DEFAULTS.knee);
    $('lAdjust').open = false;
    status('Ajoute les 2 images : départ, puis arrivée du mouvement.');
    $('learn').hidden = false;
    document.body.classList.add('sheet-open');
    $('lName').focus();
  }
  function close() {
    $('learn').hidden = true;
    document.body.classList.remove('sheet-open');
  }

  function status(text, kind = '') {
    $('lStatus').textContent = text;
    $('lStatus').className = `lstatus ${kind}`;
  }
  function setManual(joint, a, b) {
    $('lJoint').value = joint;
    $('lA').value = Math.round(a);
    $('lB').value = Math.round(b);
  }

  async function loadImage(file) {
    const url = URL.createObjectURL(file);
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

  function paint(key, highlight) {
    const s = slots[key];
    const cv = $(`lCv_${key}`);
    cv.width = s.canvas.width;
    cv.height = s.canvas.height;
    const ctx = cv.getContext('2d');
    ctx.drawImage(s.canvas, 0, 0);
    if (s.lm) drawSkeleton(ctx, s.lm, highlight);
  }

  async function onFile(key, file) {
    if (!file || busy) return;
    busy = true;
    try {
      status('Analyse de l’image…');
      const canvas = await loadImage(file);
      slots[key] = { canvas, lm: await detectImage(canvas) };
      $(`lSlot_${key}`).classList.add('filled');
      paint(key, null);
      analyse();
    } catch (e) {
      status(`Image illisible : ${e.message || e}`, 'warn');
    } finally {
      busy = false;
    }
  }

  function analyse() {
    if (!slots.start || !slots.end) {
      status(slots.start ? 'Ajoute maintenant l’image d’arrivée.' : 'Ajoute maintenant l’image de départ.');
      return;
    }
    const r = learnExercise(slots.start.lm, slots.end.lm);
    if (r.ok) {
      const best = r.ranking[0];
      const idx = JOINTS[best.jointKey][best.side];
      paint('start', idx);
      paint('end', idx);
      setManual(r.jointKey, r.startAngle, r.endAngle);
      status(`${JOINTS[r.jointKey].label} suivi : ${r.startAngle}° → ${r.endAngle}°. Donne un nom et enregistre.`, 'ok');
    } else {
      $('lAdjust').open = true;
      status(`${REASONS[r.reason]} Tu peux aussi régler l’articulation à la main ci-dessous.`, 'warn');
    }
  }

  const toBlob = (c) => new Promise((res) => c.toBlob(res, 'image/jpeg', 0.85));

  async function save() {
    const name = $('lName').value.trim();
    const jointKey = $('lJoint').value;
    const startAngle = Number($('lA').value);
    const endAngle = Number($('lB').value);
    if (!name) return status('Donne un nom à l’exercice.', 'warn'), $('lName').focus();
    if (!slots.start || !slots.end) return status('Il manque une image (départ ou arrivée).', 'warn');
    if (![startAngle, endAngle].every((a) => a >= 0 && a <= 180)) return status('Les angles vont de 0 à 180°.', 'warn');
    if (Math.abs(endAngle - startAngle) < MIN_LEARN_DELTA) return status(`Écart trop faible : au moins ${MIN_LEARN_DELTA}° entre départ et arrivée.`, 'warn');
    status('Enregistrement…');
    const id = (crypto.randomUUID?.() || String(Date.now()));
    try {
      await saveExercise({
        id, name, jointKey, startAngle, endAngle,
        startImg: await toBlob(slots.start.canvas),
        endImg: await toBlob(slots.end.canvas),
        createdAt: Date.now(),
      });
    } catch (e) {
      return status(`Enregistrement impossible sur ce téléphone : ${e.message || e}`, 'warn');
    }
    close();
    onSaved(id);
  }

  ['start', 'end'].forEach((k) => {
    $(`lFile_${k}`).onchange = (e) => { onFile(k, e.target.files?.[0]); e.target.value = ''; };
  });
  $('lJoint').onchange = () => setManual($('lJoint').value, ...DEFAULTS[$('lJoint').value]);
  $('lSave').onclick = save;
  $('lCancel').onclick = close;
  $('learn').addEventListener('keydown', (e) => e.key === 'Escape' && close());

  return { open, close };
}
