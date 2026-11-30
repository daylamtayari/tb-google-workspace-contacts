"use strict";

// People API Person -> vCard 4.0, built as jCard and serialized by ical.js.

function primaryFirst(list) {
  return [...(list ?? [])].sort(
    (a, b) => Number(!!b.metadata?.primary) - Number(!!a.metadata?.primary)
  );
}

function uniqueBy(list, key) {
  const seen = new Set();
  return list.filter(item => {
    const k = key(item);
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function emailType(type) {
  return type === "home" ? "home" : "work";
}

function telType(type) {
  switch (type) {
    case "mobile": return "cell";
    case "home": return "home";
    case "homeFax": return ["home", "fax"];
    case "workFax": return ["work", "fax"];
    case "pager": return "pager";
    default: return "work";
  }
}

function formatLocation(loc) {
  const parts = [
    loc.value,
    loc.buildingId && `Building ${loc.buildingId}`,
    loc.floor && `Floor ${loc.floor}`,
    loc.floorSection && `Section ${loc.floorSection}`,
    loc.deskCode && `Desk ${loc.deskCode}`,
  ].filter(Boolean);
  return parts.join(", ");
}

function vcardTimestamp(date) {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

const VCard = {
  fromPerson(person, { uid = null, rev = new Date() } = {}) {
    const props = [["version", {}, "text", "4.0"]];
    if (uid) props.push(["uid", {}, "text", uid]);

    const name = primaryFirst(person.names)[0];
    const emails = uniqueBy(primaryFirst(person.emailAddresses), e => e.value?.toLowerCase());

    props.push(["fn", {}, "text", name?.displayName || emails[0]?.value || person.resourceName]);
    if (name) {
      props.push(["n", {}, "text", [
        name.familyName ?? "",
        name.givenName ?? "",
        name.middleName ?? "",
        name.honorificPrefix ?? "",
        name.honorificSuffix ?? "",
      ]]);
    }

    for (const nick of uniqueBy(person.nicknames ?? [], n => n.value)) {
      props.push(["nickname", {}, "text", nick.value]);
    }

    emails.forEach((email, i) => {
      const params = { type: emailType(email.type) };
      if (i === 0) params.pref = "1";
      props.push(["email", params, "text", email.value]);
    });

    for (const phone of uniqueBy(primaryFirst(person.phoneNumbers), p => p.canonicalForm || p.value)) {
      props.push(["tel", { type: telType(phone.type) }, "text", phone.canonicalForm || phone.value]);
    }

    const org = primaryFirst(person.organizations)[0];
    if (org?.name || org?.department) {
      props.push(["org", {}, "text", org.department ? [org.name ?? "", org.department] : org.name]);
    }
    if (org?.title) props.push(["title", {}, "text", org.title]);

    for (const addr of primaryFirst(person.addresses)) {
      const structured = [
        addr.poBox, addr.extendedAddress, addr.streetAddress,
        addr.city, addr.region, addr.postalCode, addr.country,
      ].map(v => v ?? "");
      if (structured.every(v => !v)) {
        if (!addr.formattedValue) continue;
        structured[2] = addr.formattedValue;
      }
      props.push(["adr", { type: addr.type === "home" ? "home" : "work" }, "text", structured]);
    }

    const locations = (person.locations ?? [])
      .filter(loc => loc.current !== false)
      .map(formatLocation)
      .filter(Boolean);
    if (locations.length) {
      props.push(["note", {}, "text", locations.map(l => `Location: ${l}`).join("\n")]);
    }

    props.push(["x-google-resourcename", {}, "unknown", person.resourceName]);
    props.push(["rev", {}, "timestamp", vcardTimestamp(rev)]);

    return ICAL.stringify(["vcard", props, []]);
  },

  // Recovery key linking a local card back to its directory entry.
  resourceNameOf(vCard) {
    try {
      const value = new ICAL.Component(ICAL.parse(vCard)).getFirstPropertyValue("x-google-resourcename");
      return value ? String(value) : null;
    } catch {
      return null;
    }
  },
};
