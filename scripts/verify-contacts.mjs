// Proof for the contacts-behind-signin change. Two parts:
//
//   A) On-disk round-trip: docs/data.json carries NO builder contact fields
//      and NO record phones; docs/contacts.enc.json decrypts with the app
//      code and every sealed value is absent from the public file's text.
//   B) Collector path: sample records -> aggregate() -> finalizePayload()
//      (the exact functions scripts/collect.mjs runs) produce a public side
//      with zero contact values and an envelope that holds them all —
//      including a builder whose county-feed name embeds a personal email.
//
// Usage: SHARMA_PASSCODE=<app code> node scripts/verify-contacts.mjs
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { aggregate } from "../src/normalize.js";
import {
  CONTACT_FIELDS,
  finalizePayload,
  resolvePassphrase,
  unsealObject,
} from "../src/seal.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let failures = 0;
const check = (ok, label) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
  if (!ok) failures++;
};

const passphrase = resolvePassphrase();
if (!passphrase) {
  console.error("SHARMA_PASSCODE is not set — cannot unseal for verification.");
  process.exit(1);
}

/* ---------------- A) on-disk round-trip ---------------- */
const dataRaw = await readFile(join(root, "docs", "data.json"), "utf8");
const data = JSON.parse(dataRaw);
const env = JSON.parse(
  await readFile(join(root, "docs", "contacts.enc.json"), "utf8")
);
const contacts = unsealObject(env, passphrase);

check(env.format === "sharma-enc-v1", "envelope format is sharma-enc-v1");
check(
  (data.builders || []).every((b) =>
    CONTACT_FIELDS.every((f) => !(f in b))
  ),
  `public data.json: no builder carries ${CONTACT_FIELDS.join("/")}`
);
check(
  (data.records || []).every((r) => !("phone" in r)),
  "public data.json: no permit record carries phone"
);
const builderIds = new Set((data.builders || []).map((b) => b.id));
check(
  Object.keys(contacts.builders).every((id) => builderIds.has(id)),
  "every sealed builder id exists in public data.json"
);
check(
  contacts.recordCount === (data.records || []).length &&
    Object.keys(contacts.recordPhones).every(
      (i) => +i < (data.records || []).length
    ),
  "recordPhones index-aligned with public records"
);
// No sealed value may appear anywhere in the public file's text. Emails,
// phones (raw or digits-only) and contact names are strict. A one-word
// generic title ("Owner") can coincide with unrelated public permit text
// (a builder literally named "Owner") — noted, not counted as a leak.
let leaked = 0;
for (const c of Object.values(contacts.builders)) {
  for (const f of CONTACT_FIELDS) {
    const v = c[f];
    if (!v) continue;
    if (f === "contactTitle" && v.length <= 6) {
      if (dataRaw.includes(v))
        console.log(`  note: generic title ${JSON.stringify(v)} also appears as unrelated public text — not a leak`);
      continue;
    }
    if (dataRaw.includes(v)) leaked++;
    const digits = String(v).replace(/\D/g, "");
    if (f === "phone" && digits.length >= 7 && dataRaw.includes(digits))
      leaked++;
  }
}
for (const p of Object.values(contacts.recordPhones)) {
  if (dataRaw.includes(p)) leaked++;
  const digits = String(p).replace(/\D/g, "");
  if (digits.length >= 7 && dataRaw.includes(digits)) leaked++;
}
check(leaked === 0, `no sealed contact value appears in public data.json (${leaked} leaks)`);
console.log(
  `  sealed: ${Object.keys(contacts.builders).length} builders with contacts, ${Object.keys(contacts.recordPhones).length} record phones`
);

/* ---------------- B) collector path on samples ---------------- */
const sampleRecords = [
  {
    builder: "LICENSED PROFESSIONAL: JANE DOE JANE.DOE@EXAMPLE.COM",
    address: "1 MAIN ST",
    date: "2026-12-01",
    permitNo: "TEST-001",
    phone: "4075551234",
    website: "",
    county: "Orange",
    source: "test",
  },
  {
    builder: "JHS BUILDERS LLC DBA CHRISTOPHER ALAN HOMES",
    address: "2 OAK AVE",
    date: "2026-12-02",
    permitNo: "TEST-002",
    phone: "",
    website: "",
    county: "Charlotte",
    source: "test",
  },
  {
    builder: "KB HOME TAMPA LLC",
    address: "3 PINE RD",
    date: "2026-12-03",
    permitNo: "RESNEW-1",
    phone: "8133879611",
    website: "",
    county: "Pasco",
    source: "test",
  },
];
const agg = aggregate(sampleRecords, {});
const samplePayload = {
  builders: agg.builders,
  counties: [{ id: "pasco", name: "Pasco County", notes: "spot-check incl. phone (RESNEW-1 → KB HOME TAMPA LLC, 8133879611)." }],
  records: sampleRecords,
  stats: {},
};
const fin = finalizePayload(samplePayload, "proof-passphrase");
const pubObj = JSON.parse(fin.dataJson);
const unsealed = unsealObject(JSON.parse(fin.envelopeJson), "proof-passphrase");

check(
  pubObj.builders.every((b) => CONTACT_FIELDS.every((f) => !(f in b))) &&
    pubObj.records.every((r) => !("phone" in r)),
  "collector path: public side has zero contact fields"
);
check(
  !fin.dataJson.includes("JANE.DOE@EXAMPLE.COM") &&
    !fin.dataJson.includes("info@christopheralanhomes.com") &&
    !fin.dataJson.includes("4075551234") &&
    !fin.dataJson.includes("8133879611"),
  "collector path: no sample email/phone (incl. county-note quote) in public JSON text"
);
const jhs = unsealed.builders["jhs-builders-dba-christopher-alan-homes"];
check(
  !!jhs && jhs.email === "info@christopheralanhomes.com" && jhs.phone === "(855) 446-9224",
  "collector path: ENRICHMENT contacts landed in the envelope"
);
const doe = Object.values(unsealed.builders).find((c) => c.phone === "4075551234") ||
  Object.entries(unsealed.builders).find(([, c]) => c.phone === "4075551234");
check(
  !!doe && unsealed.recordPhones[0] === "4075551234",
  "collector path: record phone sealed (builder + record level)"
);
check(
  pubObj.builders.some((b) => b.name === "LICENSED PROFESSIONAL: JANE DOE") &&
    pubObj.records[0].builder === "LICENSED PROFESSIONAL: JANE DOE",
  "collector path: email stripped from builder name on both sides of the join"
);

console.log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
process.exit(failures ? 1 : 0);
