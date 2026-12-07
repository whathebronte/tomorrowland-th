// ============================================================
//  FIREBASE CONFIG — Dan, paste your firebaseConfig here.
//
//  Firebase console > Project settings (gear) > General >
//  Your apps > Web app. Copy the whole firebaseConfig object
//  over the placeholder values below, then commit and push.
//
//  Until this is filled in, the app shows a plain
//  "setup not finished" note instead of the sign-in screen.
// ============================================================

export const firebaseConfig = {
  apiKey: "YOUR_API_KEY",
  authDomain: "YOUR_PROJECT.firebaseapp.com",
  projectId: "YOUR_PROJECT_ID",
  storageBucket: "YOUR_PROJECT.firebasestorage.app",
  messagingSenderId: "YOUR_SENDER_ID",
  appId: "YOUR_APP_ID",
};

export function configIsPlaceholder() {
  return (
    !firebaseConfig.apiKey ||
    firebaseConfig.apiKey.startsWith("YOUR_") ||
    firebaseConfig.projectId.startsWith("YOUR_")
  );
}
