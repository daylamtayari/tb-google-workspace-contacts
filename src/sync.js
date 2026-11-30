"use strict";

// Directory -> address book reconciliation, written as a resumable state
// machine. The background page is a Limited Event Page that can be torn down
// at any time, so progress is checkpointed after every page and photo batch.
//
// Non-idle cursor shape:
//   { phase: "listing" | "photos", mode: "full" | "incremental", paramHash,
//     syncToken, pageToken, nextSyncToken, seen: [resourceName], stats }

const BOOK_NAME = "Google Workspace Directory (read only)";
const RESUME_ALARM = "sync-resume";
const PHOTO_SIZE = 256;
const PHOTO_BATCH = 6;

const AddressBooks = messenger.addressBooks;
const Contacts = messenger.addressBooks.contacts;

function newListingCursor(paramHash, syncToken) {
  return {
    phase: "listing",
    mode: syncToken ? "incremental" : "full",
    paramHash,
    syncToken,
    pageToken: null,
    nextSyncToken: null,
    seen: [],
    stats: { mode: syncToken ? "incremental" : "full", created: 0, updated: 0, unchanged: 0, deleted: 0, photos: 0 },
  };
}

function personEtag(person) {
  return person.etag || (person.metadata?.sources ?? []).map(s => s.etag).join(",") || null;
}

// Google image URLs carry size options after a trailing "=", e.g. "…/abc=s100".
function photoUrlOf(person) {
  const photo = primaryFirst(person.photos).find(p => p.url && !p.default);
  if (!photo) return null;
  const eq = photo.url.indexOf("=", photo.url.lastIndexOf("/"));
  return `${eq === -1 ? photo.url : photo.url.slice(0, eq)}=s${PHOTO_SIZE}`;
}

async function ensureBook(state) {
  if (state.bookId && (await AddressBooks.get(state.bookId).catch(() => null))) {
    return { bookId: state.bookId, rebuilt: false };
  }
  // Book was deleted or local state was lost. Reuse a book with our name if
  // one exists; the following full sync re-adopts its cards.
  const existing = (await AddressBooks.list()).find(b => b.name === BOOK_NAME && !b.remote);
  const bookId = existing ? existing.id : await AddressBooks.create({ name: BOOK_NAME });
  await Store.set({ bookId, contacts: {}, syncToken: null, cursor: { phase: "idle" } });
  return { bookId, rebuilt: true };
}

// Re-derive the resourceName -> contact mapping from the cards themselves.
// Covers cards created but not yet checkpointed before a teardown, cards the
// user deleted, and duplicates.
async function reconcileWithBook(bookId, contacts) {
  const idsByResource = new Map();
  for (const card of await Contacts.list(bookId)) {
    const rn = VCard.resourceNameOf(card.vCard);
    if (!rn) continue;
    if (!idsByResource.has(rn)) idsByResource.set(rn, []);
    idsByResource.get(rn).push(card.id);
  }
  for (const rn of Object.keys(contacts)) {
    if (!idsByResource.has(rn)) delete contacts[rn];
  }
  for (const [rn, ids] of idsByResource) {
    const entry = contacts[rn];
    const keep = entry && ids.includes(entry.contactId) ? entry.contactId : ids[0];
    if (!entry || entry.contactId !== keep) {
      contacts[rn] = { contactId: keep, etag: null, remotePhotoUrl: null, photoUrl: null };
    }
    for (const id of ids) {
      if (id !== keep) await Contacts.delete(id).catch(e => console.warn("[gworkspace-directory] delete duplicate failed", id, e));
    }
  }
}

async function upsert(bookId, contacts, person) {
  const rn = person.resourceName;
  const etag = personEtag(person);
  const remotePhotoUrl = photoUrlOf(person);
  const entry = contacts[rn];

  if (entry && etag && entry.etag === etag) {
    entry.remotePhotoUrl = remotePhotoUrl;
    return "unchanged";
  }
  if (entry) {
    try {
      await Contacts.update(entry.contactId, VCard.fromPerson(person, { uid: entry.contactId }));
      // Replacing the vCard may drop the PHOTO property; let the photo phase re-apply it.
      contacts[rn] = { contactId: entry.contactId, etag, remotePhotoUrl, photoUrl: null };
      return "updated";
    } catch (e) {
      console.warn("[gworkspace-directory] update failed, recreating", rn, e);
      await Contacts.delete(entry.contactId).catch(() => {});
    }
  }
  const contactId = await Contacts.create(bookId, VCard.fromPerson(person));
  contacts[rn] = { contactId, etag, remotePhotoUrl, photoUrl: null };
  return entry ? "updated" : "created";
}

async function deleteLocal(contacts, rn) {
  const entry = contacts[rn];
  if (!entry) return false;
  await Contacts.delete(entry.contactId).catch(e => console.warn("[gworkspace-directory] delete failed", rn, e));
  delete contacts[rn];
  return true;
}

async function applyPhoto(entry) {
  const url = entry.remotePhotoUrl;
  try {
    const res = await fetch(url, { credentials: "omit", headers: { Accept: "image/jpeg,image/png" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    const type = blob.type || "image/jpeg";
    const file = new File([blob], type === "image/png" ? "photo.png" : "photo.jpg", { type });
    await Contacts.setPhoto(entry.contactId, file);
    entry.photoUrl = url;
    delete entry.photoFailedUrl;
    return true;
  } catch (e) {
    console.warn("[gworkspace-directory] photo failed", url, e);
    entry.photoFailedUrl = url;
    return false;
  }
}

// The queue is derived from the contacts map rather than stored, so it
// survives teardown for free and picks up photos after includePhotos is enabled.
async function syncPhotos(contacts, cursor, checkpoint) {
  const pending = Object.values(contacts).filter(
    e => e.remotePhotoUrl && e.remotePhotoUrl !== e.photoUrl && e.remotePhotoUrl !== e.photoFailedUrl
  );
  for (let i = 0; i < pending.length; i += PHOTO_BATCH) {
    const results = await Promise.all(pending.slice(i, i + PHOTO_BATCH).map(applyPhoto));
    cursor.stats.photos += results.filter(Boolean).length;
    await checkpoint();
  }
}

async function syncOnce() {
  const state = await Store.get();
  if (!state.refreshToken) throw new AuthRequiredError();

  const params = People.directoryParams(state.settings);
  const hash = await People.paramHash(params);

  const book = await ensureBook(state);
  const bookId = book.bookId;
  let contacts = book.rebuilt ? {} : state.contacts;
  let cursor = book.rebuilt ? { phase: "idle" } : state.cursor;
  const syncToken = book.rebuilt ? null : state.syncToken;
  const resumed = cursor.phase !== "idle";

  if (cursor.phase === "listing" && cursor.paramHash !== hash) cursor = { phase: "idle" };
  if (cursor.phase === "idle") {
    cursor = newListingCursor(hash, syncToken && state.paramHash === hash ? syncToken : null);
  }
  if (resumed || (cursor.phase === "listing" && cursor.mode === "full" && !cursor.pageToken)) {
    await reconcileWithBook(bookId, contacts);
  }
  const checkpoint = () => Store.set({ cursor, contacts });
  await checkpoint();

  if (cursor.phase === "listing") {
    for (;;) {
      let page;
      try {
        page = await People.listDirectoryPage(params, cursor);
      } catch (e) {
        const stale = e instanceof SyncTokenExpiredError ||
          (e instanceof HttpError && e.status === 400 && (cursor.pageToken || cursor.syncToken));
        if (!stale) throw e;
        console.warn("[gworkspace-directory] token rejected, starting full sync", e);
        cursor = newListingCursor(hash, null);
        await reconcileWithBook(bookId, contacts);
        await Store.set({ cursor, contacts, syncToken: null });
        continue;
      }

      const seen = new Set(cursor.seen);
      for (const person of page.people ?? []) {
        if (person.metadata?.deleted) {
          if (await deleteLocal(contacts, person.resourceName)) cursor.stats.deleted++;
          continue;
        }
        cursor.stats[await upsert(bookId, contacts, person)]++;
        if (cursor.mode === "full") seen.add(person.resourceName);
      }
      cursor.seen = [...seen];
      cursor.pageToken = page.nextPageToken ?? null;
      if (!cursor.pageToken) cursor.nextSyncToken = page.nextSyncToken ?? null;
      await checkpoint();
      if (!cursor.pageToken) break;
    }

    if (cursor.mode === "full") {
      const seen = new Set(cursor.seen);
      for (const rn of Object.keys(contacts)) {
        if (!seen.has(rn) && (await deleteLocal(contacts, rn))) cursor.stats.deleted++;
      }
    }
    cursor.phase = "photos";
    cursor.seen = [];
    await Store.set({ cursor, contacts, syncToken: cursor.nextSyncToken, paramHash: hash });
  }

  if (cursor.phase === "photos" && state.settings.includePhotos) {
    await syncPhotos(contacts, cursor, checkpoint);
  }

  await Store.set({
    cursor: { phase: "idle" },
    contacts,
    lastSyncAt: Date.now(),
    lastStats: cursor.stats,
    lastError: null,
  });
  return cursor.stats;
}

let activeSync = null;

const Sync = {
  get running() {
    return activeSync !== null;
  },

  // Single-flight. While a sync runs, a 1-minute watchdog alarm exists so a
  // torn-down event page is revived and resumes from the checkpoint.
  run() {
    if (!activeSync) {
      messenger.alarms.create(RESUME_ALARM, { periodInMinutes: 1 });
      activeSync = syncOnce()
        .catch(async e => {
          console.error("[gworkspace-directory] sync failed", e);
          await Store.set({ lastError: `${new Date().toISOString()} — ${e.message}` });
          throw e;
        })
        .finally(() => {
          activeSync = null;
          messenger.alarms.clear(RESUME_ALARM);
        });
    }
    return activeSync;
  },
};
