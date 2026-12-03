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
npm test   # moteur de mouvement (16 tests)
```

## Structure
- `motion.js` : logique pure. Angles 3D (coordonnées « monde » de MediaPipe, indépendantes de la place de la caméra), apprentissage d'un mouvement à partir de 2–3 poses clés, projection de chaque image sur ce chemin (progression 0→1), comptage à hystérésis, suivi miroir pour les exercices d'un seul bras/jambe.
- `app.js` : bibliothèque d'exercices, séance caméra, feuilles d'actions (renommer, modifier, supprimer).
- `editor.js` : création / modification d'un exercice avec 3 photos (départ, milieu facultatif, arrivée).
- `store.js` : exercices perso dans IndexedDB (sur le téléphone), lecture des exercices de l'ancienne version.
- `android/` + `.github/workflows/android.yml` : APK Capacitor signée, publiée en Release à chaque push sur `main`.

## Points de vigilance
- `@mediapipe/pose` est l'ancienne API de MediaPipe (plus maintenue). Choisie parce qu'elle embarque son modèle dans le paquet npm. Migration vers `@mediapipe/tasks-vision` possible plus tard sans toucher à `counter.js`.
- Comptage fiable seulement si les 3 articulations suivies sont visibles (de profil, corps entier, lumière correcte).
