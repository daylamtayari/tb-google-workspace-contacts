# Development

Google Workspace Directory is a Thunderbird MailExtension (manifest v3) with no
build tooling: plain JavaScript loaded straight from the extension directory and
zipped into an `.xpi`.

## Running from source

1. Thunderbird ▸ ☰ ▸ **Add-ons and Themes** ▸ gear icon ▸ **Debug Add-ons**.
2. **Load Temporary Add-on…** and pick `manifest.json` from this directory.
3. **Inspect** opens the background page console. Log lines are prefixed
   `[gworkspace-directory]`.
4. Click **Reload** on the same page after code changes.

A temporary add-on gets the same redirect URIs as an installed one (they are
derived from the add-on ID), so the OAuth client set up for normal use works for
development too. To print them from the console:

```js
await browser.identity.getRedirectURL()
```

Never commit OAuth credentials. They are entered on the options page and kept
in `storage.local`; `.gitignore` also excludes `*.secret`, `credentials*.json`
and `client_secret*.json` in case you keep a local copy.

## Building

```sh
scripts/build.sh    # writes dist/tb-google-workspace-contacts-<version>.xpi
```

The version is read from `manifest.json`. Requires `bash` and `zip`.

## Why the People API

The directory is not reachable through Thunderbird's built-in address book
types:

- **LDAP** needs Google's Secure LDAP service, which is only available on some
  Workspace editions and has to be enabled by an admin.
- **CardDAV**: Google's CardDAV endpoint only exposes *personal* Google
  Contacts, not the organization directory.

The People API's `people.listDirectoryPeople` is available to any Workspace
*user* under the `directory.readonly` scope, with no Admin SDK privileges.

### Why a local mirror rather than a search provider

`addressBooks.provider.onSearchRequest` creates a book that forwards every
lookup to the extension and stores nothing. That book cannot be browsed (it is
empty until you search) and cannot resolve a sender's name on incoming mail. A
real local book created with `addressBooks.create()` gives browsing, offline
access, autocomplete and message-header display, and a directory of a few
thousand people costs very little to store.

The catch is that an extension-created book is an ordinary read-write book; the
API cannot mark it read-only. The name "(read only)" tells users not to edit
it, and any edits are overwritten on the next sync.

## How it works

### Auth (`src/auth.js`)

OAuth 2.0 authorization code flow with PKCE through
`identity.launchWebAuthFlow`. Two redirect URIs are supported:

1. `https://<hex>.extensions.allizom.org/` (default)
2. `http://127.0.0.1/mozoauth2/<hex>` (loopback fallback; Thunderbird
   intercepts it internally, so no local listener is needed)

Google does not verify ownership of `allizom.org`, but that check only applies
to external apps going through verification. An **Internal** consent screen is
exempt, including for the sensitive `directory.readonly` scope.

Google's Web-application client type requires `client_secret` at the token
endpoint even with PKCE. The refresh token is stored in `storage.local` in
plaintext. Access tokens are refreshed with a 5-minute skew. Internal apps are
not subject to the 7-day refresh-token expiry of external apps in Testing mode.
Sign-out revokes the refresh token at `oauth2.googleapis.com/revoke`.

`accounts.google.com` needs no host permission because `launchWebAuthFlow`
owns that window. In MV3 the `host_permissions` are optional until granted, so
the options page shows a **Grant access** button when they are missing.

### Fetching (`src/people.js`)

`GET https://people.googleapis.com/v1/people:listDirectoryPeople` with:

| Parameter | Value |
|---|---|
| `sources` | `DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE`, plus `DIRECTORY_SOURCE_TYPE_DOMAIN_CONTACT` when shared contacts are enabled |
| `readMask` | `READ_MASK` in `src/people.js` |
| `pageSize` | `1000` (the maximum) |
| `requestSyncToken` | `true` on a full sync |
| `syncToken` | the stored token on an incremental sync |

Incremental syncs return deletions as a person with `metadata.deleted`. An
expired sync token returns HTTP 410 and falls back to a full resync.

When `syncToken` or `pageToken` is supplied, every other parameter must match
the call that issued the token. A hash of `{sources, readMask, pageSize}` is
stored with the token, and any change (such as toggling shared contacts) forces
a full resync instead of a 400.

### Person → vCard (`src/vcard.js`)

Thunderbird stores contacts as vCard 4.0. Cards are built as jCard and
serialized with the vendored `ical.js` (the library Thunderbird itself uses)
rather than by hand.

| vCard | Source |
|---|---|
| `FN` | `names[0].displayName`, falling back to the first email |
| `N` | family, given, middle, prefix, suffix |
| `NICKNAME` | `nicknames[]` |
| `EMAIL` (first is `PREF=1`) | `emailAddresses[]` |
| `TEL` | `phoneNumbers[]` |
| `ORG` | `organizations[0].name` + `department` |
| `TITLE` | `organizations[0].title` |
| `ADR` | `addresses[]` |
| `NOTE` | `locations[]` (desk / building) |
| `X-GOOGLE-RESOURCENAME` | `resourceName`, the recovery key if local state is lost |
| `REV` | sync timestamp |

Photos use `contacts.setPhoto(id, file)`, not the vCard `PHOTO` property. Each
is fetched at 256 px, in batches of 6, and only refetched when its URL changes.

### Sync (`src/sync.js`)

MV3 background pages in Thunderbird are terminated when idle and restarted by
registered events, with no documented timeout. The sync is therefore a
resumable state machine whose cursor is checkpointed in `storage.local` after
every API page and every photo batch:

```
idle → listing (page by page) → [full sync: delete anything not seen] → photos → idle
```

While a sync is running, a 1-minute `sync-resume` alarm revives the page so it
continues from its checkpoint. On resume, the book is re-reconciled using each
card's `X-GOOGLE-RESOURCENAME`, so cards created after the last checkpoint are
not duplicated.

If the stored `bookId` no longer exists, the add-on reuses a local book with
the expected name or creates a new one, and does a full resync.

### Scheduling (`src/background.js`)

A periodic `browser.alarms` alarm (default 720 minutes, minimum 15), plus a run
on `runtime.onStartup`, `runtime.onInstalled` and the **Sync now** button. All
listeners are registered at the top level so the event page can be revived by
them.

## storage.local schema

See `STORE_DEFAULTS` in `src/store.js`:

```
clientId, clientSecret, refreshToken, accessToken, accessTokenExpiresAt,
bookId, syncToken, paramHash, lastSyncAt, lastError, lastStats,
cursor:   { phase: "idle" | "listing" | "photos", ... },
contacts: { "people/c123": { contactId, etag, remotePhotoUrl, photoUrl, photoFailedUrl } },
settings: { intervalMinutes, includeSharedContacts, includePhotos, useLoopbackRedirect }
```

## Manual test checklist

There are no automated tests. Before a release, check end to end:

1. **Auth:** sign in from the options page with no `redirect_uri_mismatch`.
2. **First sync:** the contact count is close to the known headcount. Spot-check
   one card for name, email, title, department, phone and photo.
3. **Autocomplete:** a partial colleague name in *To:* shows them.
4. **Incoming mail:** a message from a colleague shows their directory name and
   photo.
5. **Incremental:** **Sync now** again finishes quickly with about 0 changes.
6. **Resumability:** restarting Thunderbird mid-sync resumes from the
   checkpoint rather than page 1.
7. **Parameter change:** toggling *Include domain shared contacts* forces a
   clean full resync rather than a 400.

## Layout

```
manifest.json
src/background.js   alarms, messages, top-level listeners
src/auth.js         PKCE, launchWebAuthFlow, token refresh, sign-out
src/people.js       People API client: paging, sync tokens, backoff
src/vcard.js        Person -> vCard 4.0 via ical.js
src/sync.js         reconciliation, deletions, photos, checkpointing
src/store.js        storage.local schema
src/options.*       settings and status UI
vendor/ical.min.js  ical.js 2.2.1 (UMD build), MPL-2.0
scripts/build.sh    XPI packaging
```

## CI and releases

- `.github/workflows/build.yml` runs on every push to `main` and every pull
  request. It checks that `manifest.json` is valid and that every file it
  references exists, syntax-checks the JavaScript, builds the `.xpi` and
  uploads it as a workflow artifact.
- `.github/workflows/autorelease.yml` runs when a `vX.Y` or `vX.Y.Z` tag is
  pushed. It checks that the tag matches the `manifest.json` version, builds the
  `.xpi`, and publishes a GitHub release with the `.xpi` plus `SHA256SUMS` and
  `MD5SUMS`.
- Dependabot keeps the GitHub Actions versions up to date. `ical.js` is
  vendored, so update it by hand.

To cut a release:

```sh
# bump "version" in manifest.json, commit, then
git tag v1.0.1
git push origin v1.0.1
```
