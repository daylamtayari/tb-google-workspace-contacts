"use strict";

const $ = id => document.getElementById(id);
const REQUIRED_ORIGINS = messenger.runtime.getManifest().host_permissions;

function showActionError(e) {
  $("action-error").textContent = e ? e.message || String(e) : "";
}

async function render() {
  const s = await Store.get();
  const { running } = await messenger.runtime.sendMessage({ type: "status" }).catch(() => ({ running: false }));

  $("status-auth").textContent = s.refreshToken ? "Signed in" : "Not signed in";
  $("status-sync").textContent = running
    ? `Syncing (${s.cursor.phase})…`
    : s.cursor.phase !== "idle" ? "Interrupted — will resume on next run" : "Idle";
  $("status-last").textContent = s.lastSyncAt ? new Date(s.lastSyncAt).toLocaleString() : "Never";
  $("status-count").textContent = String(Object.keys(s.contacts).length);
  const st = s.lastStats;
  $("status-stats").textContent = st
    ? `${st.mode}: ${st.created} created, ${st.updated} updated, ${st.unchanged} unchanged, ${st.deleted} deleted, ${st.photos} photos`
    : "—";
  $("status-error").textContent = s.lastError ?? "";

  $("sign-in").hidden = !!s.refreshToken;
  $("sign-out").hidden = !s.refreshToken;
  $("sync-now").disabled = !s.refreshToken || running;

  const granted = await messenger.permissions.contains({ origins: REQUIRED_ORIGINS });
  $("permission-warning").hidden = granted;
}

async function loadForm() {
  const { clientId, clientSecret, settings } = await Store.get("clientId", "clientSecret", "settings");
  $("client-id").value = clientId;
  $("client-secret").value = clientSecret;
  $("use-loopback").checked = settings.useLoopbackRedirect;
  $("interval").value = settings.intervalMinutes;
  $("include-shared").checked = settings.includeSharedContacts;
  $("include-photos").checked = settings.includePhotos;

  const uris = Auth.redirectUris();
  $("redirect-allizom").textContent = uris.allizom;
  $("redirect-loopback").textContent = uris.loopback;
}

async function saveSettings() {
  const { settings } = await Store.get("settings");
  const interval = Math.max(15, Number($("interval").value) || 720);
  $("interval").value = interval;
  await Store.set({
    settings: {
      ...settings,
      intervalMinutes: interval,
      includeSharedContacts: $("include-shared").checked,
      includePhotos: $("include-photos").checked,
      useLoopbackRedirect: $("use-loopback").checked,
    },
  });
  await messenger.runtime.sendMessage({ type: "settingsChanged" });
}

async function syncNow() {
  showActionError(null);
  $("sync-now").disabled = true;
  const pending = messenger.runtime.sendMessage({ type: "syncNow" });
  await render();
  const result = await pending;
  if (!result.ok) showActionError(new Error(result.error));
  await render();
}

$("save-credentials").addEventListener("click", async () => {
  const clientId = $("client-id").value.trim();
  const clientSecret = $("client-secret").value.trim();
  const previous = await Store.get("clientId");
  const values = { clientId, clientSecret };
  if (previous.clientId && previous.clientId !== clientId) {
    // Tokens are bound to the client that issued them.
    Object.assign(values, { refreshToken: null, accessToken: null, accessTokenExpiresAt: 0 });
  }
  await Store.set(values);
  $("credentials-saved").hidden = false;
  setTimeout(() => { $("credentials-saved").hidden = true; }, 2000);
});

$("sign-in").addEventListener("click", async () => {
  showActionError(null);
  try {
    await Auth.signIn();
    await syncNow();
  } catch (e) {
    showActionError(e);
  }
});

$("sign-out").addEventListener("click", async () => {
  showActionError(null);
  await Auth.signOut();
});

$("sync-now").addEventListener("click", () => syncNow().catch(showActionError));

$("grant-permissions").addEventListener("click", async () => {
  await messenger.permissions.request({ origins: REQUIRED_ORIGINS });
  await render();
});

for (const id of ["use-loopback", "interval", "include-shared", "include-photos"]) {
  $(id).addEventListener("change", () => saveSettings().catch(showActionError));
}

messenger.storage.onChanged.addListener((changes, area) => {
  if (area === "local") render();
});

loadForm().then(render);
