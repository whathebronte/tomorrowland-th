// Firestore rules test: proves per-user isolation for plans.
// Run against the emulator (never a live project):
//   firebase emulators:exec --only firestore "node tests/rules.test.mjs"
// Needs: npm i -D @firebase/rules-unit-testing firebase
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} from "@firebase/rules-unit-testing";
import { readFileSync } from "node:fs";

const testEnv = await initializeTestEnvironment({
  projectId: "tomorrowland-th-test",
  firestore: {
    rules: readFileSync(new URL("../firestore.rules", import.meta.url), "utf8"),
    host: "127.0.0.1",
    port: 8080,
  },
});

const alice = testEnv.withSecurityRulesDisabled((ctx) => ctx.firestore());
const aliceDb = testEnv.authenticatedContext("alice").firestore();
const bobDb = testEnv.authenticatedContext("bob").firestore();
const anonDb = testEnv.unauthenticatedContext().firestore();

const plan = { picks: { "0": "must" }, splits: {}, bufferMinutes: 15 };

// Seed both plans with rules disabled.
await alice.doc("users/alice").set(plan);
await alice.doc("users/bob").set(plan);

// Each person can read and write only their own plan.
await assertSucceeds(aliceDb.doc("users/alice").get());
await assertSucceeds(aliceDb.doc("users/alice").set(plan));
await assertFails(aliceDb.doc("users/bob").get());
await assertFails(aliceDb.doc("users/bob").set(plan));
await assertFails(bobDb.doc("users/alice").get());
await assertFails(bobDb.doc("users/alice").delete());

// Signed-out visitors get nothing.
await assertFails(anonDb.doc("users/alice").get());
await assertFails(anonDb.doc("users/alice").set(plan));

// Nobody can list the users collection (no directory of users).
await assertFails(aliceDb.collection("users").get());

// No extra fields sneak into a plan document.
await assertFails(
  aliceDb.doc("users/alice").set({ ...plan, admin: true }),
);

console.log("rules test: all isolation checks passed");
await testEnv.cleanup();
process.exit(0);
