# AmpliSon – Volume Booster

Extension pour **Opera GX** (et tout navigateur Chromium) qui amplifie le son des vidéos et des films
**au-delà de 100 %**, avec un panneau de réglages audio complet.

<p align="center"><img src="docs/popup.png" alt="Panneau AmpliSon" width="320"></p>

## Fonctions

| Fonction | Détail |
|---|---|
| **Volume de 0 à 600 %** | Monte le son quand la vidéo est déjà à 100 % et reste trop faible. Précis à 0,01 dB près. |
| **Mono** | Mélange gauche + droite : plus de film dont le son ne sort que d'un côté. |
| **Gauche / Droite / Inversé** | Copie un seul canal sur les deux oreilles, ou échange gauche et droite. |
| **Balance** | Curseur gauche ↔ droite (double-clic = recentrer). |
| **Égaliseur 3 bandes** | Graves, voix (dialogues), aigus, avec préréglages Normal / Voix / Cinéma / Graves+ / Nuit. |
| **Compresseur « mode nuit »** | Relève les dialogues faibles et abaisse les explosions (Léger / Moyen / Fort). |
| **Limiteur anti-saturation** | Évite la distorsion quand le son est très amplifié. |
| **Vumètres G/D en direct** | Voyez immédiatement si un côté est silencieux ou si le son sature. |
| **Mode capture d'onglet** | Pour **Netflix**, Disney+, Prime Video et toute vidéo que le navigateur interdit de traiter directement : capte tout le son de l'onglet, le traite, puis le rejoue. |
| **Réglages par site** | Chaque site retient ses réglages ; l'onglet « Partout » sert de valeur par défaut. |
| **Raccourcis clavier** | `Alt+Maj+↑` / `↓` : volume ±25 %, `Alt+Maj+M` : mono, `Alt+Maj+P` : on/off. Modifiables dans `opera://extensions/shortcuts`. |
| **Pastille sur l'icône** | Affiche le volume actuel (ex. « 250 »). |

Fonctionne aussi dans les lecteurs intégrés (iframes), sur les médias ajoutés après coup et sur les fichiers
locaux (voir plus bas).

## Installation (mode développeur)

1. Ouvrir `opera://extensions`.
2. Activer **Mode développeur** (en haut à droite).
3. Cliquer **Charger l'extension non empaquetée** et choisir le dossier de ce dépôt.
4. (Optionnel) Épingler l'icône dans la barre d'outils.

Pour lire des **fichiers locaux** (`file:///…`) : ouvrir « Détails » de l'extension et activer
**Autoriser l'accès aux URL de fichier**.

Après une modification du code : bouton ↻ de l'extension dans `opera://extensions`, puis recharger l'onglet.

## Utilisation

1. Lancer la vidéo (un clic dans la page est nécessaire une première fois : règle du navigateur).
2. Cliquer sur l'icône AmpliSon et régler le volume. Les réglages sont enregistrés pour le site.
3. Le sélecteur **Ce site / Partout** choisit où s'appliquent les réglages.

## Netflix et vidéos protégées : mode capture

Le navigateur interdit de traiter directement l'audio de certaines sources. Dans ces cas AmpliSon **ne touche à
rien** (la vidéo garde son son normal), le panneau l'indique et propose le bouton **Activer le mode capture** :

- **Vidéos protégées par DRM** (Netflix, Disney+, Prime Video…).
- **Vidéos servies par un autre domaine sans autorisation CORS** (certains lecteurs qui chargent un `.mp4` direct).
- **Lecteurs qui utilisent déjà leur propre traitement audio** (Web Audio).

Mode capture : cliquer l'icône AmpliSon **sur l'onglet de la vidéo** (le clic sur l'icône est ce qui autorise la
capture), puis « Activer le mode capture ». Tous les réglages (volume, mono, égaliseur…) s'appliquent alors à tout
le son de l'onglet. Arrêt : même bouton, ou fermeture de l'onglet. À savoir :

- Le son capturé peut avoir un **très léger retard** sur l'image.
- Un seul traitement à la fois par onglet ; l'autre mode se met en retrait automatiquement.
- La capture est à relancer après un redémarrage du navigateur.

## Fonctionnement

- `content/engine.js` : chaîne Web Audio (matrice des canaux → égaliseur → compresseur → gain → limiteur → sortie
  + sondes de niveau). Aucune dépendance aux API de l'extension.
- `content/content.js` : détecte les `<video>` / `<audio>` (y compris shadow DOM et iframes), les branche
  uniquement quand les réglages ne sont pas neutres, et n'accroche jamais une vidéo à un contexte audio suspendu.
- `shared/settings.js` : réglages et stockage (`chrome.storage.local`), clés `as:global` et `as:site:<hôte>`.
- `background/service-worker.js` : pastille, raccourcis clavier, coordination du mode capture, injection dans les
  onglets déjà ouverts.
- `offscreen/` : document hors écran qui reçoit le flux audio capturé (`chrome.tabCapture`), le fait passer par
  la même chaîne audio et le rejoue.
- `popup/` : interface.
- `tools/make-icons.js` : régénère les icônes (`node tools/make-icons.js`).

Aucune donnée n'est envoyée nulle part : tout reste en local dans le navigateur.
