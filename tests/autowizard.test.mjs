// Tests for "signed out + no key → the key wizard opens by itself" (js/keyTools.js, js/keyWizard.js).
// Run:  node --test tests/autowizard.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { AUTO_SNOOZE_MS, hasStoredSession, shouldAutoOpenWizard } from "../js/keyTools.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** A Storage-like object for hasStoredSession. */
function storageOf(entries) {

    const names = Object.keys(entries);

    return {
        get length() { return names.length; },
        key: index => names[index] ?? null,
        getItem: name => (name in entries ? entries[name] : null)
    };
}

const REF = "ecveafyfgelsyamoheyn";

// ---------------- the saved session ----------------

test("hasStoredSession: a saved Supabase session counts, even an expired access token", () => {

    assert.equal(hasStoredSession(storageOf({ [`sb-${REF}-auth-token`]: JSON.stringify({ access_token: "a", refresh_token: "r", expires_at: 1 }) })), true);
    assert.equal(hasStoredSession(storageOf({ [`sb-${REF}-auth-token`]: JSON.stringify({ refresh_token: "r" }) })), true);
    assert.equal(hasStoredSession(storageOf({ [`sb-${REF}-auth-token`]: JSON.stringify({ currentSession: { access_token: "a" } }) })), true, "the older storage shape");
});

test("hasStoredSession: nothing, other keys, the throw-away sign-in client, junk and blocked storage do not count", () => {

    assert.equal(hasStoredSession(storageOf({})), false);
    assert.equal(hasStoredSession(storageOf({ lotus_theme: "dark", "lotus-native-oauth": JSON.stringify({ access_token: "a" }) })), false);
    assert.equal(hasStoredSession(storageOf({ [`sb-${REF}-auth-token`]: "null" })), false);
    assert.equal(hasStoredSession(storageOf({ [`sb-${REF}-auth-token`]: "{broken" })), false);
    assert.equal(hasStoredSession(storageOf({ [`sb-${REF}-auth-token`]: JSON.stringify({ user: {} }) })), false);

    const blocked = { get length() { throw new Error("denied"); }, key() { return null; }, getItem() { return null; } };

    assert.equal(hasStoredSession(blocked), false);
    assert.equal(hasStoredSession(undefined), false);
});

// ---------------- the decision ----------------

test("signed out and no key: open", () => {

    assert.deepEqual(shouldAutoOpenWizard({}), { open: true, reason: "open" });
});

test("never when signed in, when a key exists, or when it was turned off", () => {

    assert.deepEqual(shouldAutoOpenWizard({ signedIn: true }), { open: false, reason: "signed-in" });
    assert.deepEqual(shouldAutoOpenWizard({ hasKey: true }), { open: false, reason: "has-key" });
    assert.deepEqual(shouldAutoOpenWizard({ enabled: false }), { open: false, reason: "disabled" });
});

test("never for on-device only, and never over something else on screen", () => {

    assert.deepEqual(shouldAutoOpenWizard({ routeMode: "local" }), { open: false, reason: "local-only" });
    assert.deepEqual(shouldAutoOpenWizard({ routeMode: "cloud" }), { open: true, reason: "open" });
    assert.deepEqual(shouldAutoOpenWizard({ busy: true }), { open: false, reason: "busy" });
});

test("after it was closed it stays away for a while, then comes back", () => {

    const closedAt = 1_000_000;

    assert.equal(shouldAutoOpenWizard({ lastDismissAt: closedAt, now: closedAt + 60_000 }).reason, "snoozed");
    assert.equal(shouldAutoOpenWizard({ lastDismissAt: closedAt, now: closedAt + AUTO_SNOOZE_MS - 1 }).reason, "snoozed");
    assert.equal(shouldAutoOpenWizard({ lastDismissAt: closedAt, now: closedAt + AUTO_SNOOZE_MS }).open, true);

    // A clock that went backwards, or a value that is not a time, must not lock it out for good.
    assert.equal(shouldAutoOpenWizard({ lastDismissAt: closedAt, now: closedAt - 5000 }).open, true);
    assert.equal(shouldAutoOpenWizard({ lastDismissAt: NaN }).open, true);
    assert.equal(shouldAutoOpenWizard({ lastDismissAt: 0 }).open, true);
});

test("the reason order: turned off beats everything, signed in beats a missing key", () => {

    assert.equal(shouldAutoOpenWizard({ enabled: false, signedIn: true, hasKey: true }).reason, "disabled");
    assert.equal(shouldAutoOpenWizard({ signedIn: true, hasKey: false }).reason, "signed-in");
});

// ---------------- wiring ----------------

test("the wizard schedules the automatic opening, remembers a dismissal and offers a way out", async () => {

    const wizard = await readFile(join(root, "js/keyWizard.js"), "utf8");
    const settings = await readFile(join(root, "js/settings.js"), "utf8");

    assert.match(wizard, /scheduleAutoOpen\(\);/);
    assert.match(wizard, /openKeyWizard\(\{ auto: true \}\)/);
    assert.match(wizard, /wiz\.auto && wiz\.step !== "done"/, "only a wizard closed without a key is snoozed");
    assert.match(wizard, /data-action="sign-in"/);
    assert.match(wizard, /data-action="auto-off"/);
    assert.match(wizard, /getElementById\("splash-screen"\)/, "never over the splash screen");

    assert.match(settings, /settings-keywiz-auto/);
    assert.match(settings, /setAutoOpenEnabled\(event\.target\.checked\)/);
});
