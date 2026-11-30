"use strict";

// People API client for people.listDirectoryPeople.

const LIST_DIRECTORY_URL = "https://people.googleapis.com/v1/people:listDirectoryPeople";
const READ_MASK =
  "metadata,names,nicknames,emailAddresses,phoneNumbers,organizations,locations,addresses,photos";
const PAGE_SIZE = 1000;
const MAX_ATTEMPTS = 5;

class SyncTokenExpiredError extends Error {
  constructor(message) {
    super(message);
    this.name = "SyncTokenExpiredError";
  }
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function backoffMs(attempt) {
  return Math.min(60_000, 1000 * 2 ** (attempt - 1)) + Math.random() * 500;
}

function retryAfterMs(res) {
  const seconds = Number(res.headers.get("Retry-After"));
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
}

// Google reports an expired sync token as HTTP 410 or as an ErrorInfo with
// reason EXPIRED_SYNC_TOKEN, depending on the endpoint.
function isExpiredSyncToken(status, body) {
  if (status === 410) return true;
  return (body?.error?.details ?? []).some(d => d.reason === "EXPIRED_SYNC_TOKEN");
}

async function requestJson(url) {
  let reauthorized = false;
  for (let attempt = 1; ; attempt++) {
    const token = await Auth.getAccessToken();
    let res;
    try {
      res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    } catch (e) {
      if (attempt >= MAX_ATTEMPTS) throw e;
      await sleep(backoffMs(attempt));
      continue;
    }
    if (res.ok) return res.json();

    const body = await res.json().catch(() => null);
    const message = body?.error?.message || res.statusText;
    if (res.status === 401 && !reauthorized) {
      reauthorized = true;
      await Auth.invalidateAccessToken();
      continue;
    }
    if (isExpiredSyncToken(res.status, body)) throw new SyncTokenExpiredError(message);
    if ((res.status === 429 || res.status >= 500) && attempt < MAX_ATTEMPTS) {
      await sleep(retryAfterMs(res) ?? backoffMs(attempt));
      continue;
    }
    throw new HttpError(res.status, `People API ${res.status}: ${message}`);
  }
}

const People = {
  directoryParams(settings) {
    const sources = ["DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE"];
    if (settings.includeSharedContacts) sources.push("DIRECTORY_SOURCE_TYPE_DOMAIN_CONTACT");
    return { sources, readMask: READ_MASK, pageSize: PAGE_SIZE };
  },

  // Sync and page tokens are only valid with the parameters that issued them.
  async paramHash(params) {
    const bytes = new TextEncoder().encode(JSON.stringify(params));
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return Array.from(digest, b => b.toString(16).padStart(2, "0")).join("");
  },

  // requestSyncToken is always sent so continuation calls match the call
  // that issued the token.
  listDirectoryPage(params, { pageToken, syncToken }) {
    const url = new URL(LIST_DIRECTORY_URL);
    for (const source of params.sources) url.searchParams.append("sources", source);
    url.searchParams.set("readMask", params.readMask);
    url.searchParams.set("pageSize", String(params.pageSize));
    url.searchParams.set("requestSyncToken", "true");
    if (syncToken) url.searchParams.set("syncToken", syncToken);
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    return requestJson(url);
  },
};
