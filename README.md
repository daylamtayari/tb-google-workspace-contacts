# Google Workspace Directory for Thunderbird

A Thunderbird add-on that mirrors your organization's Google Workspace
**Directory** into a local Thunderbird address book named
**"Google Workspace Directory (read only)"**. Colleagues then autocomplete when
you compose, and their names and photos show up on incoming mail.

Any Workspace user can use it. No admin privileges are needed, though a Google
Cloud project with an OAuth client has to be set up once (see below).

## Features

- **Full local copy of the directory.** Domain profiles and, optionally, domain
  shared contacts are synced into a regular address book, so they can be
  browsed, searched and used offline, not just looked up while composing.
- **Rich contact cards.** Names, nicknames, email addresses, phone numbers,
  organization, department, job title, addresses, desk location and profile
  photos.
- **Fast incremental syncs.** After the first full sync, only changes are
  fetched, and people removed from the directory are removed from the book.
  Photos are only downloaded again when they change.
- **Automatic schedule.** Syncs every 12 hours by default (configurable), at
  startup, and whenever you click **Sync now**.
- **Resumable.** A sync interrupted by Thunderbird closing or suspending the
  add-on picks up where it left off, without creating duplicate contacts.
- **Private.** Your OAuth client and sign-in tokens are kept in your
  Thunderbird profile and only sent to Google.

> The book is managed entirely by the add-on. Thunderbird has no way to make an
> add-on's address book truly read-only, so any changes you make to it by hand
> are overwritten on the next sync.

## Requirements

- Thunderbird 151 or newer.
- A Google Workspace account whose admin has contact and profile sharing
  enabled for the domain.
- Permission to create a Google Cloud project in your Workspace organization
  (or able to request IT to create an OAuth client for you).

## One-time Google Cloud setup

1. Create a Google Cloud project **owned by your Workspace organization**.
2. Enable the **People API**.
3. **OAuth consent screen**: choose user type **Internal**, and add the scope
   `https://www.googleapis.com/auth/directory.readonly`. Internal apps need no
   verification submission.
4. **Credentials ▸ Create OAuth client ID ▸ Web application.** Leave the
   redirect URIs empty for now; you will add them after installing the add-on.
   Note the client ID and client secret.
5. If **Admin console ▸ Security ▸ Access and data control ▸ API controls**
   restricts third-party access, the admin needs to mark the client ID as
   **Trusted**. A project inside your organization usually already counts as
   domain-owned.

## Installation

1. Download the latest `tb-google-workspace-contacts-<version>.xpi` from the
   [Releases page](https://github.com/daylamtayari/tb-google-workspace-contacts/releases/latest).
2. In Thunderbird open ☰ ▸ **Add-ons and Themes**.
3. Click the gear icon ▸ **Install Add-on From File…** and pick the downloaded
   `.xpi`.

The `.xpi` is not signed by Mozilla. If Thunderbird refuses to install it,
check `xpinstall.signatures.required` in Settings ▸ General ▸
**Config Editor…**.

## Configuration

1. In **Add-ons and Themes**, open the add-on's **Options**. It opens in a tab.
2. If you see *"Thunderbird has not granted access to Google's servers yet"*,
   click **Grant access**.
3. The options page shows two redirect URIs. Add **both** as *Authorized
   redirect URIs* on your OAuth client in Google Cloud. They look like:
   - `https://<hex>.extensions.allizom.org/`
   - `http://127.0.0.1/mozoauth2/<hex>`

   Changes in Google Cloud can take from 5 minutes to a few hours to take
   effect.
4. Enter the client ID and client secret, then click **Save**.
5. Click **Sign in with Google**. The first full sync starts immediately.

Under **Sync settings** you can change the sync interval and choose whether to
include domain shared contacts and photos. Changing which contacts are included
triggers a full resync.

To stop syncing, click **Sign out**. This revokes the add-on's access with
Google. The address book stays in Thunderbird until you delete it.

## Troubleshooting

- **"Authorization page could not be loaded" when signing in.** Thunderbird
  hides Google's real error. Usually it is `redirect_uri_mismatch`: check that
  both redirect URIs from the options page are registered exactly. If Google
  will not accept the `allizom.org` URI, tick *Sign in using the loopback
  redirect URI* and try again.
- **`403` errors.** Your client ID needs to be marked **Trusted** under API
  controls in the Admin console (setup step 5).
- **Sign-in works but few or no contacts appear.** Your admin has to enable
  contact and profile sharing for the domain. Use the pre-flight check above to
  confirm.
- The options page shows the status of the last sync and the last error.

## Security notes

- The OAuth client secret and refresh token are stored unencrypted in your
  Thunderbird profile (`storage.local`). Google requires a secret for
  Web-application clients even with PKCE; here it acts as a public-client
  credential.
- The add-on only requests read-only access to the directory
  (`directory.readonly`) and only talks to Google's People API, OAuth and photo
  servers.

## Development

See [DEV.md](DEV.md) for running from source, building, how sync works and
project layout.

## License

Released into the public domain under [The Unlicense](LICENSE).

The bundled [ical.js](https://github.com/kewisch/ical.js) is MPL-2.0, see
[vendor/ical.LICENSE](vendor/ical.LICENSE).

## AI Disclosure

This project was designed and tested by humans but all code was generated by Claude Fable 5.1 and Opus 5.5.
