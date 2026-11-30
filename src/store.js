"use strict";

// storage.local schema. Every key is read through Store.get() so callers
// always see a fully-populated value even on a fresh profile.
const STORE_DEFAULTS = {
  clientId: "",
  clientSecret: "",
  refreshToken: null,
  accessToken: null,
  accessTokenExpiresAt: 0,

  bookId: null,
  syncToken: null,
  paramHash: null,
  lastSyncAt: null,
  lastError: null,
  lastStats: null,

  // Sync checkpoint; see sync.js for the shape of non-idle cursors.
  cursor: { phase: "idle" },

  // resourceName -> { contactId, etag, remotePhotoUrl, photoUrl, photoFailedUrl }
  contacts: {},

  settings: {
    intervalMinutes: 720,
    includeSharedContacts: true,
    includePhotos: true,
    useLoopbackRedirect: false,
  },
};

const Store = {
  async get(...keys) {
    const wanted = keys.length ? keys : Object.keys(STORE_DEFAULTS);
    const stored = await messenger.storage.local.get(wanted);
    const result = {};
    for (const key of wanted) {
      result[key] = key in stored ? stored[key] : structuredClone(STORE_DEFAULTS[key]);
    }
    if (result.settings) {
      result.settings = { ...STORE_DEFAULTS.settings, ...result.settings };
    }
    return result;
  },

  set(values) {
    return messenger.storage.local.set(values);
  },
};
