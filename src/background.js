"use strict";

const SYNC_ALARM = "sync";
const MIN_INTERVAL_MINUTES = 15;

async function ensureSyncAlarm() {
  const { settings } = await Store.get("settings");
  const period = Math.max(MIN_INTERVAL_MINUTES, Number(settings.intervalMinutes) || 720);
  const alarm = await messenger.alarms.get(SYNC_ALARM);
  if (alarm?.periodInMinutes === period) return;
  await messenger.alarms.create(SYNC_ALARM, { delayInMinutes: period, periodInMinutes: period });
}

// Automatic triggers stay quiet until the user has signed in. Failures are
// recorded in lastError by Sync.run().
async function syncIfSignedIn() {
  const { refreshToken } = await Store.get("refreshToken");
  if (refreshToken) Sync.run().catch(() => {});
}

// All listeners are registered at top level so they can revive the event page.

messenger.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === SYNC_ALARM || alarm.name === RESUME_ALARM) syncIfSignedIn();
});

messenger.runtime.onStartup.addListener(async () => {
  await ensureSyncAlarm();
  await syncIfSignedIn();
});

messenger.runtime.onInstalled.addListener(async () => {
  await ensureSyncAlarm();
  await syncIfSignedIn();
});

messenger.runtime.onMessage.addListener(message => {
  switch (message?.type) {
    case "syncNow":
      return Sync.run().then(
        stats => ({ ok: true, stats }),
        e => ({ ok: false, error: e.message })
      );
    case "settingsChanged":
      return ensureSyncAlarm().then(() => ({ ok: true }));
    case "status":
      return Promise.resolve({ running: Sync.running });
  }
  return undefined;
});
