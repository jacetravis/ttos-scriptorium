import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { zipStore } from "../src/lib/scriptorium/io.ts";
import { filesForImport, imagesInZip } from "../src/lib/scriptorium/import-sources.ts";
import { ABOUT_SCHEMA, acceptDeckAbout, reliquaryAboutEntry } from "../src/lib/scriptorium/deck-about.ts";

const note = {
  schema: ABOUT_SCHEMA,
  creators: [
    { id: "a", name: "Ada Maker", role: "author", biography: "Ada writes the guidebook.", biographyOrigin: "creator" },
    { id: "b", name: "Io Painter", role: "artist" },
  ],
  deck: { title: "Sample Oracle", description: "A made-up deck for the test.", tradition: "oracle", cardCount: 12 },
  links: [{ id: "site", kind: "website", url: "https://ada.example/oracle" }, { kind: "website", url: "javascript:alert(1)" }],
  purchaseLinks: [
    { id: "shop", tier: "retailer", url: "https://shop.example/ada" },
    { id: "own", tier: "direct", url: "https://ada.example/buy" },
    { id: "local", tier: "direct", url: "http://localhost/secret" },
  ],
  sources: [{ url: "https://ada.example/oracle", verifiedOn: "2026-12-22" }],
};

test("a supplied creator note is kept and unsafe links are not copied", () => {
  const accepted = acceptDeckAbout(note);
  assert.equal(accepted.warning, null);
  const parsed = JSON.parse(accepted.json ?? "{}") as { creators: { name: string }[]; links: { url: string }[]; purchaseLinks: { url: string; tier: string }[] };
  assert.equal(parsed.creators.length, 2);
  assert.deepEqual(parsed.links.map((item) => item.url), ["https://ada.example/oracle"]);
  assert.deepEqual(parsed.purchaseLinks.map((item) => item.tier), ["retailer", "direct"]);
  assert.equal(acceptDeckAbout("{").json, null);
  assert.match(acceptDeckAbout("{").warning ?? "", /could not be read/);
  assert.equal(acceptDeckAbout({ schema: "other", creators: [{ name: "Ada", role: "author" }] }).json, null);
  assert.equal(reliquaryAboutEntry(null), null);
  assert.equal(reliquaryAboutEntry("{"), null);
  const entry = reliquaryAboutEntry(accepted.json);
  assert.equal(entry?.name, "about.json");
  assert.equal(JSON.parse(new TextDecoder().decode(entry?.bytes ?? new Uint8Array())).deck.title, "Sample Oracle");
});

test("a zip keeps its about.json beside the photographs and a missing note invents nothing", async () => {
  const photo = new Uint8Array([1, 2, 3, 4]);
  const withNote = zipStore([
    { name: "images/card.jpg", data: photo },
    { name: "about.json", data: new TextEncoder().encode(JSON.stringify(note)) },
    { name: "notes.txt", data: new Uint8Array([9]) },
  ]);
  const read = await imagesInZip(withNote);
  assert.equal(read.images.length, 1);
  assert.equal(read.images[0]?.name, "card.jpg");
  assert.equal(read.skipped, 1);
  const opened = await filesForImport([new File([withNote], "deck.zip", { type: "application/zip" })]);
  assert.equal(opened.files.length, 1);
  assert.equal(JSON.parse(opened.aboutJson ?? "{}").deck.title, "Sample Oracle");
  assert.match(opened.notices.join(" "), /was not rewritten/);
  const bare = zipStore([{ name: "images/card.jpg", data: photo }]);
  const plain = await filesForImport([new File([bare], "plain.zip", { type: "application/zip" })]);
  assert.equal(plain.aboutJson, null);
  assert.equal(plain.notices.some((item) => item.includes("about.json")), false);
  const broken = zipStore([
    { name: "images/card.jpg", data: photo },
    { name: "about.json", data: new TextEncoder().encode("{") },
  ]);
  const failed = await filesForImport([new File([broken], "broken.zip", { type: "application/zip" })]);
  assert.equal(failed.files.length, 1);
  assert.equal(failed.aboutJson, null);
  assert.match(failed.notices.join(" "), /could not be read/);
});

test("the reliquary export writes about.json only when a note was supplied", () => {
  const source = readFileSync(new URL("../src/lib/scriptorium/batch-export.ts", import.meta.url), "utf8");
  assert.match(source, /reliquaryAboutEntry\(req\.deckAboutJson\)/);
  assert.match(source, /aboutEntry\.name/);
  assert.equal(source.includes("Ada Maker"), false);
});
