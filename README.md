# Compteur de reps
Web app mobile perso qui compte les répétitions de musculation à la caméra et les annonce à voix haute. Tout tourne sur le téléphone : aucune image ne sort de l'appareil, aucun coût.

## Stack
- HTML/CSS/JS vanilla (ES modules), sans build.
- Détection de pose : MediaPipe Pose (`@mediapipe/pose` 0.5.1675469404, modèle *lite*), fichiers servis localement depuis `mp/`.
- Voix : Web Speech API (`speechSynthesis`), bip : Web Audio.

## Lancer en local
```bash
python3 -m http.server 8765   # puis http://localhost:8765
```
La caméra exige HTTPS (ou localhost). Pour le téléphone : héberger sur GitHub Pages.

## Tests
```bash
node --test counter.test.mjs   # logique de comptage (16 tests)
```

## Structure
- `counter.js` : logique pure (angle, choix du côté visible, machine à états à hystérésis). Un exercice = 3 articulations + angle de départ + angle d'arrivée.
- `app.js` : caméra / vidéo, boucle de détection, rendu, voix.
- `learn.js` : écran « Nouvel exercice » (2 images → articulation + angles appris, réglage manuel possible).
- `store.js` : exercices perso stockés dans IndexedDB, sur le téléphone uniquement.
- `index.html` : interface.
- `mp/` : moteur et modèle MediaPipe (≈ 18 Mo, chargés une fois puis mis en cache par le navigateur).

## Points de vigilance
- `@mediapipe/pose` est l'ancienne API de MediaPipe (plus maintenue). Choisie parce qu'elle embarque son modèle dans le paquet npm. Migration vers `@mediapipe/tasks-vision` possible plus tard sans toucher à `counter.js`.
- Comptage fiable seulement si les 3 articulations suivies sont visibles (de profil, corps entier, lumière correcte).
