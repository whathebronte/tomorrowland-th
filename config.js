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
  apiKey: "AIzaSyCipZdZQA_Bv0K2XzfH2Z-7Hq97uAVIdOA",
  authDomain: "tomorrowland-th.firebaseapp.com",
  projectId: "tomorrowland-th",
  storageBucket: "tomorrowland-th.firebasestorage.app",
  messagingSenderId: "1002774853012",
  appId: "1:1002774853012:web:74403af65c8a4f1213cb81",
};

export function configIsPlaceholder() {
  return (
    !firebaseConfig.apiKey ||
    firebaseConfig.apiKey.startsWith("YOUR_") ||
    firebaseConfig.projectId.startsWith("YOUR_")
  );
}
