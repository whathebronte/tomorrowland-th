# Tomorrowland Thailand — Set Planner

A shareable web app for planning your sets at Tomorrowland Thailand,
Fri 11 to Sun 13 Dec 2026, Wisdom Valley, Pattaya. Modelled on Dan's
Muse space of the same name: browse the full timetable, mark sets as
**must see** or **maybe**, get warned about clashes and tight stage
changes, resolve clashes (keep one, or split a pair), and export your
schedule as a story-format image (1080 x 1920), a calendar file, or
plain text.

**Plans are private.** You sign in with Google, and your plan is yours
alone: it lives in a single Firestore document that only your account
can read or write. There is no shared or group view. The exported
image heading carries your own first name (e.g. "Dan's Schedule").

The app is a plain static site (no build step) hosted on GitHub Pages,
with Firebase Auth + Firestore as the backend — the same pattern as
the tarot queue and palm-queue apps.

## Files

| File | What it is |
| --- | --- |
| `index.html` | The page shell |
| `app.js` | The whole app (views, clash engine, exports) |
| `data.js` | The official timetable (159 sets) and artist profiles — generated, do not hand-edit |
| `config.js` | The Firebase config — **Dan pastes the real values here** |
| `styles.css` | The cream / Anton / Space Grotesk theme |
| `assets/` | Artist photos and the two fonts, bundled |
| `firestore.rules` | Security rules enforcing per-user private plans |
| `firebase.json` | Emulator settings for local rules testing |

## Dan: go-live steps

You already created the repo. The Firebase project steps are the same
shape as the tarot-queue setup:

1. **Create the Firebase project** at
   [console.firebase.google.com](https://console.firebase.google.com):
   name it (e.g. `tomorrowland-th`), turn Google Analytics off, stay
   on the free Spark plan.
2. **Turn on Google sign-in:** Build > Authentication > Get started >
   Sign-in method > enable **Google**, with your email as the support
   email. (No anonymous sign-in needed for this app.)
3. **Create the database:** Build > Firestore Database > Create
   database, `(default)`, location **asia-southeast1 (Singapore)**,
   start in production mode.
4. **Publish the rules:** Firestore Database > Rules — delete the
   default rules, paste the whole of `firestore.rules` from this repo,
   Publish. These rules are what keep every plan private: a signed-in
   user can read and write only their own `users/{uid}` document.
5. **Register the web app:** Project settings (gear) > General > Your
   apps > Web (`</>`), nickname `tomorrowland-th-web`, do **not** tick
   Firebase Hosting. Copy the whole `firebaseConfig` object.
6. **Paste the config:** put those values into `config.js` in this
   repo (replace every `YOUR_…` placeholder), commit and push. Until
   this is done the app shows a plain "setup not finished" note.
7. **Authorise the domain:** Authentication > Settings > Authorized
   domains > add **whathebronte.github.io** (keep `localhost`).
8. **Turn on GitHub Pages:** repo Settings > Pages > deploy from
   branch `main`, folder `/ (root)`. The app will live at
   `https://whathebronte.github.io/tomorrowland-th/`.

Then open the Pages URL, sign in with Google, and plan. Friends do
exactly the same with their own Google accounts — each of them gets
their own private plan automatically.

## Remaining go-live steps (status: 7 Dec 2026)

Already done: the Firebase project `tomorrowland-th` exists, Google
sign-in is enabled, Firestore `(default)` is created in
asia-southeast1, the web app `tomorrowland-th-web` is registered, the
real `firebaseConfig` is pasted into `config.js`, and
`whathebronte.github.io` is in the Firebase authorized domains.

Still to run, in order:

1. **Push this repo** — still waiting for Dan's word. Nothing below
   goes live until the commit is on GitHub.
2. **Publish the rules:** Firebase console > project
   `tomorrowland-th` > Build > Firestore Database > Rules. Delete the
   default deny-all text, paste the whole of `firestore.rules` from
   this repo exactly as written (it is the source of truth), and
   click Publish.
3. **Turn on GitHub Pages:** github.com/whathebronte/tomorrowland-th >
   Settings > Pages > deploy from branch `main`, folder `/ (root)`.
4. **Open the live app:** `https://whathebronte.github.io/tomorrowland-th/`
   — the `whathebronte.github.io` domain is already in the Firebase
   authorized domains, so Google sign-in works there straight away.

## Trying it without Firebase (demo mode)

Open the app with `?demo` on the URL (locally:
`http://localhost:8000/?demo`). Demo mode uses a pretend account
("Dan Palma") and keeps the plan in the browser only — it never
touches Firebase, and it ignores `config.js` entirely.

## Local development

```sh
python3 -m http.server 8000   # then open http://localhost:8000/?demo
```

Rules test (needs the Firebase CLI and a Java runtime for the
emulator):

```sh
firebase emulators:exec --only firestore "node tests/rules.test.mjs"
```

The test signs in two pretend users against the emulator and proves
the first cannot read or write the second's plan document.
