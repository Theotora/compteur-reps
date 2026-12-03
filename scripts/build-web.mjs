// Copy the static web app into www/ (Capacitor's webDir). GitHub Pages keeps serving the repo root.
import { cpSync, rmSync, mkdirSync } from 'node:fs';

const FILES = ['index.html', 'app.js', 'motion.js', 'editor.js', 'store.js', 'mp'];
rmSync('www', { recursive: true, force: true });
mkdirSync('www');
for (const f of FILES) cpSync(f, `www/${f}`, { recursive: true });
console.log(`www/ ready (${FILES.length} entries)`);
