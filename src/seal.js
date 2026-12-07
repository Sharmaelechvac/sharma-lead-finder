// Lead Finder contacts sealing.
//
// Builder contact details (contactName, contactTitle, email, phone) and the
// per-permit record phones NEVER ship in the public docs/data.json. They live
// in docs/contacts.enc.json — a sharma-enc-v1 envelope (PBKDF2-SHA256, 600k
// iterations, AES-256-GCM) sealed with the same app code as
// docs/services.enc.json. The app decrypts it with the code the user already
// typed for the Service Companies unlock and merges it in memory only.
//
// Writers (scripts/collect.mjs, scripts/merge-staged.mjs) FAIL CLOSED: with
// no passphrase in the environment they write nothing at all, so a
// regeneration can never re-emit plaintext contacts into data.json.
import {
  pbkdf2Sync,
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "node:crypto";
import { cleanName, slugId } from "./normalize.js";

export const CONTACT_FIELDS = ["contactName", "contactTitle", "email", "phone"];
const ITERATIONS = 600000;

// The passphrase is the app code (the same one that unlocks
// docs/services.enc.json in the app). It comes from the environment only —
// never hard-code it, never commit it.
export function resolvePassphrase() {
  return process.env.SHARMA_PASSCODE || process.env.LF_CONTACTS_PASSPHRASE || null;
}

// Split a full payload into { pub, contacts }: `pub` is a deep copy with all
// contact data removed (safe to write to docs/data.json); `contacts` is the
// plaintext object that gets sealed into docs/contacts.enc.json.
export function splitContacts(payload) {
  const pub = JSON.parse(JSON.stringify(payload));
  const contacts = {
    app: "sharma-lead-finder-contacts",
    version: 1,
    generatedAt: new Date().toISOString(),
    builders: {},
    recordPhones: {},
    recordCount: (pub.records || []).length,
  };
  // Raw + digits-only forms of every contact phone, used to scrub the two
  // county ops notes that quoted a builder phone from a spot-check.
  const phoneForms = new Set();
  const notePhone = (p) => {
    if (!p) return;
    phoneForms.add(String(p));
    const d = String(p).replace(/\D/g, "");
    if (d) phoneForms.add(d);
  };

  for (const b of pub.builders || []) {
    // Clean any email embedded in the display name, and keep the id in sync
    // with the name (the app joins records to builders by slugId(name)).
    const cleaned = cleanName(b.name);
    if (cleaned && cleaned !== b.name) {
      b.name = cleaned;
      b.id = slugId(cleaned);
    }
    const c = {};
    for (const f of CONTACT_FIELDS) {
      if (b[f]) {
        c[f] = b[f];
        if (f === "phone") notePhone(b[f]);
      }
      delete b[f];
    }
    if (Object.keys(c).length) contacts.builders[b.id] = c;
    // Public has-contact indicators: the UI can show "has phone / has email"
    // filters and a locked hint without holding the values.
    b.hasPhone = !!c.phone;
    b.hasEmail = !!c.email;
    b.hasContact = !!(c.contactName || c.contactTitle);
  }

  (pub.records || []).forEach((r, i) => {
    if (r.builder) r.builder = cleanName(r.builder);
    if (r.phone) {
      contacts.recordPhones[i] = r.phone;
      notePhone(r.phone);
    }
    delete r.phone;
  });

  for (const c of pub.counties || []) {
    if (!c.notes) continue;
    let n = String(c.notes);
    for (const p of phoneForms) {
      if (p.length >= 7) n = n.split(p).join("");
    }
    c.notes = n
      .replace(/,\s*\)/g, ")")
      .replace(/\(\s*\)/g, "")
      .replace(/\s{2,}/g, " ")
      .replace(/\s+([.,)])/g, "$1")
      .trim();
  }

  return { pub, contacts };
}

export function sealObject(obj, passphrase) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = pbkdf2Sync(
    Buffer.from(String(passphrase), "utf8"),
    salt,
    ITERATIONS,
    32,
    "sha256"
  );
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([
    cipher.update(Buffer.from(JSON.stringify(obj), "utf8")),
    cipher.final(),
  ]);
  const ct = Buffer.concat([body, cipher.getAuthTag()]);
  return {
    format: "sharma-enc-v1",
    kdf: "PBKDF2-SHA256",
    hash: "SHA-256",
    iterations: ITERATIONS,
    cipher: "AES-GCM-256",
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    ciphertext: ct.toString("base64"),
  };
}

export function unsealObject(env, passphrase) {
  const key = pbkdf2Sync(
    Buffer.from(String(passphrase), "utf8"),
    Buffer.from(env.salt, "base64"),
    env.iterations || ITERATIONS,
    32,
    "sha256"
  );
  const ct = Buffer.from(env.ciphertext, "base64");
  const dec = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(env.iv, "base64")
  );
  dec.setAuthTag(ct.subarray(ct.length - 16));
  const pt = Buffer.concat([
    dec.update(ct.subarray(0, ct.length - 16)),
    dec.final(),
  ]);
  return JSON.parse(pt.toString("utf8"));
}

// One call for writers: returns the exact strings to write to
// docs/data.json and docs/contacts.enc.json.
export function finalizePayload(payload, passphrase) {
  const { pub, contacts } = splitContacts(payload);
  return {
    dataJson: JSON.stringify(pub),
    envelopeJson: JSON.stringify(sealObject(contacts, passphrase), null, 1),
    contacts,
  };
}
