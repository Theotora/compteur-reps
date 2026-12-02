// Custom exercises stored on the phone (IndexedDB: images are too big for localStorage).
// Record: { id, name, jointKey, startAngle, endAngle, startImg: Blob, endImg: Blob, createdAt }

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
    const result = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(result?.result ?? result);
    t.onerror = () => reject(t.error);
  });
}

export const listExercises = async () => {
  try {
    const all = await tx('readonly', (s) => s.getAll());
    return all.sort((a, b) => a.createdAt - b.createdAt);
  } catch {
    return []; // storage unavailable: presets still work
  }
};
export const saveExercise = (ex) => tx('readwrite', (s) => s.put(ex));
export const deleteExercise = (id) => tx('readwrite', (s) => s.delete(id));
