// Custom exercises stored on the phone (IndexedDB: images are too big for localStorage).
// v2 record: { id, name, model, moves, images: [Blob|null ×3], poses: [{lm, wlm}|null ×3], createdAt, v: 2 }
// v1 records (previous version) have { jointKey, startAngle, endAngle, startImg, endImg } and are normalised on read.

const DB = 'reps';
const STORE = 'exercises';

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
  });
}

function normalise(r) {
  if (r.v === 2) return r;
  return { ...r, images: [r.startImg ?? null, null, r.endImg ?? null], poses: [null, null, null] };
}

export async function listExercises() {
  try {
    const all = await tx('readonly', (s) => s.getAll());
    return all.map(normalise).sort((a, b) => a.createdAt - b.createdAt);
  } catch {
    return []; // storage unavailable: presets still work
  }
}
export const saveExercise = (ex) => tx('readwrite', (s) => s.put(ex));
export const deleteExercise = (id) => tx('readwrite', (s) => s.delete(id));
