// One-off migration / manual re-seal: split the contacts out of the current
// docs/data.json into docs/contacts.enc.json (see src/seal.js). The
// collector and merge-staged do this on every write; this script exists for
// the initial migration and for manual re-seals.
// Usage: SHARMA_PASSCODE=<app code> node scripts/seal-contacts.mjs
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { finalizePayload, resolvePassphrase } from "../src/seal.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dataPath = join(root, "docs", "data.json");
const contactsPath = join(root, "docs", "contacts.enc.json");

const passphrase = resolvePassphrase();
if (!passphrase) {
  console.error(
    "SHARMA_PASSCODE is not set — refusing to run: contacts must be sealed, never written in plaintext."
  );
  process.exit(1);
}

const payload = JSON.parse(await readFile(dataPath, "utf8"));
const fin = finalizePayload(payload, passphrase);
await writeFile(dataPath, fin.dataJson);
await writeFile(contactsPath, fin.envelopeJson);
console.log(`Wrote ${dataPath} (contacts stripped)`);
console.log(
  `Sealed contacts: ${Object.keys(fin.contacts.builders).length} builders, ${Object.keys(fin.contacts.recordPhones).length} permit-record phones -> ${contactsPath}`
);
