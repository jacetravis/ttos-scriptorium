import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { decodeBaselineJpeg } from "../src/lib/scriptorium/jpeg-baseline.ts";
import { sha256Hex } from "../src/lib/scriptorium/io.ts";
import { decodeStraightPng } from "../src/lib/scriptorium/png-straight.ts";
import { defaultOutputPolicy, normalizeOutputPolicy, pixelPolicyKey } from "../src/lib/scriptorium/output-policy.ts";
import {
  CARDS_CSV_HEADER,
  PLACEHOLDER_MEANING,
  backFilename,
  cardsCsv,
  csvCell,
  deckTitleFromFilename,
  faceFilename,
  neutralDeckSettings,
  partitionCollection,
  reliquaryCardRow,
  reliquaryEntryName,
  reliquaryStructureIssues,
  stridePreview,
  type ReliquaryCard,
} from "../src/lib/scriptorium/reliquary.ts";
import { collectionDeliveryDecision, encodeDeckRaster, THRESHOLD_PROFILES, TTOS_CURRENT } from "../src/lib/scriptorium/threshold.ts";
import type { Raster } from "../src/lib/scriptorium/types.ts";
import { ZipStream } from "../src/lib/scriptorium/zip-stream.ts";

const PARSER = "/tmp/ttos/velomere/src/lib/cards/zip.ts";
const TAROT = /fool|magician|priestess|empress|emperor|hierophant|chariot|strength|hermit|wheel|justice|hanged|death|temperance|devil|tower|star|judgement|world|wands|cups|swords|pentacles|major arcana/i;

function paint(width: number, height: number, red: number, transparent = false): Raster {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      data[offset] = red;
      data[offset + 1] = (x * 3 + y) & 255;
      data[offset + 2] = 40;
      data[offset + 3] = transparent && x === 0 ? 0 : 255;
    }
  }
  return { width, height, data };
}

function ids(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `source-${String(index + 1).padStart(3, "0")}`);
}

test("a Reliquary archive is named only when deck.json, cards.csv, and images/ are present", () => {
  assert.deepEqual(reliquaryStructureIssues(["cards.csv", "deck.json", "images/card-001.jpg"]), []);
  assert.deepEqual(reliquaryStructureIssues(["cards.csv", "deck.json"]), ["images/ is missing."]);
  assert.ok(reliquaryStructureIssues(["images/card-001.jpg"]).includes("deck.json is missing."));
});

type Built = {
  bytes: Uint8Array;
  files: Map<string, Uint8Array>;
  encodes: number;
  maxChunk: number;
  writes: number;
};

async function buildDeck(sourceIds: string[], options: { cardOrder?: string[]; backId?: string | null; pngIds?: Set<string> } = {}): Promise<Built> {
  const layout = partitionCollection(sourceIds, options.cardOrder ?? [], options.backId ?? null);
  const parts: Uint8Array[] = [];
  let maxChunk = 0;
  let writes = 0;
  const zip = new ZipStream({
    write: async (chunk) => {
      writes += 1;
      maxChunk = Math.max(maxChunk, chunk.byteLength);
      parts.push(chunk);
    },
    close: async () => {},
    abort: async () => {},
  });
  const staged: Array<{ sourceId: string; filename: string; basename: string; role: "card-face" | "shared-back"; faceNumber: number | null; sha256: string; format: "jpeg" | "png"; width: number; height: number; bytes: number }> = [];
  let encodes = 0;
  for (const sourceId of layout.order) {
    const index = sourceIds.indexOf(sourceId);
    const wantPng = options.pngIds?.has(sourceId) ?? false;
    const extension = wantPng ? "png" : "jpg";
    const named = reliquaryEntryName(layout, sourceId, extension);
    const delivery = await encodeDeckRaster(paint(12, 16, 20 + (index % 200), wantPng), THRESHOLD_PROFILES.legacy, named.path);
    encodes += 1;
    assert.equal(Object.hasOwn(delivery, "bytes"), true);
    const filename = delivery.filename;
    await zip.add(filename, delivery.bytes);
    const basename = filename.split("/").pop() ?? filename;
    staged.push({ sourceId, filename, basename, role: named.role, faceNumber: named.faceNumber, sha256: delivery.sha256, format: delivery.format, width: delivery.width, height: delivery.height, bytes: delivery.bytes.byteLength });
    assert.equal(await sha256Hex(delivery.bytes), delivery.sha256);
    const decoded = delivery.format === "png" ? await decodeStraightPng(delivery.bytes) : decodeBaselineJpeg(delivery.bytes);
    assert.equal(decoded.width, delivery.width);
    assert.equal(decoded.height, delivery.height);
    assert.equal(decoded.data.length, delivery.width * delivery.height * 4);
  }
  const faces = staged.filter((item) => item.role === "card-face").sort((a, b) => (a.faceNumber ?? 0) - (b.faceNumber ?? 0));
  const back = staged.find((item) => item.role === "shared-back") ?? null;
  const csv = cardsCsv(faces.map((face) => reliquaryCardRow(face.faceNumber ?? 0, face.basename)));
  const deck = neutralDeckSettings(back?.basename ?? null);
  await zip.add("cards.csv", new TextEncoder().encode(csv));
  await zip.add("deck.json", new TextEncoder().encode(JSON.stringify(deck, null, 2)));
  await zip.add("threshold-edition.json", new TextEncoder().encode(JSON.stringify({
    schema: "threshold-edition/1",
    photographs: staged.length,
    cardFaces: faces.length,
    sharedBacks: back ? 1 : 0,
    archiveEntries: staged.length + 3,
    encodedBytes: staged.reduce((sum, item) => sum + item.bytes, 0),
    images: staged.map((item) => ({ sourceId: item.sourceId, filename: item.filename, sha256: item.sha256, role: item.role })),
  })));
  await zip.finish();
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return { bytes, files: unzip(bytes), encodes, maxChunk, writes };
}

function unzip(bytes: Uint8Array): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  let offset = 0;
  while (offset + 30 < bytes.length) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset);
    if (view.getUint32(0, true) !== 0x04034b50) break;
    const nameLen = view.getUint16(26, true);
    const extra = view.getUint16(28, true);
    const size = view.getUint32(18, true);
    const name = new TextDecoder().decode(bytes.subarray(offset + 30, offset + 30 + nameLen));
    const start = offset + 30 + nameLen + extra;
    files.set(name, bytes.slice(start, start + size));
    offset = start + size;
  }
  return files;
}

test("order, name, and back do not change the pixel plan", () => {
  const studio = normalizeOutputPolicy({ fidelity: "threshold", thresholdProfile: "standard", dimensions: "grouped" });
  const deck = normalizeOutputPolicy({
    package: "reliquary",
    fidelity: "threshold",
    thresholdProfile: "standard",
    dimensions: "grouped",
    filename: "Velvet Mirror.zip",
    sharedBackSourceId: "source-079",
    cardOrder: ["source-003", "source-001", "source-003"],
  });
  assert.equal(deck.package, "reliquary");
  assert.deepEqual(deck.cardOrder, ["source-003", "source-001"]);
  assert.equal(pixelPolicyKey(deck), pixelPolicyKey(studio));
  assert.equal(pixelPolicyKey(normalizeOutputPolicy({ package: "deck" })), pixelPolicyKey(defaultOutputPolicy()));
  assert.equal(normalizeOutputPolicy({ package: "deck" }).package, "future");
  assert.equal(normalizeOutputPolicy({ package: "future" }).package, "future");
  assert.equal(deckTitleFromFilename("Velvet Mirror.zip"), "Velvet Mirror");
});

test("a future-ready collection still counts photographs, and a deck counts faces", () => {
  const over = collectionDeliveryDecision("reliquary", 78, 557_153_882);
  assert.equal(over.finish, true);
  assert.equal(over.compatible, false);
  assert.match(over.reason, /card faces|160\.0 MB/);
  assert.equal(collectionDeliveryDecision("reliquary", 78, 1_000_000).compatible, true);
  assert.equal(collectionDeliveryDecision("reliquary", 201, 1_000).compatible, false);
  assert.match(collectionDeliveryDecision("reliquary", 201, 1_000).reason, /201 card faces/);
  assert.equal(collectionDeliveryDecision("future", 79, 557_153_882).finish, true);
  assert.equal(collectionDeliveryDecision("current", 79, 557_153_882).compatible, false);
  assert.equal(TTOS_CURRENT.maxCards, 200);
});

test("placeholder rows do not invent tarot, and CSV quoting survives comma, quote, and Unicode", () => {
  const row = reliquaryCardRow(1, "card-001.jpg");
  assert.equal(row.name, "Card 001");
  assert.equal(row.suit, "custom");
  assert.equal(row.rank, "");
  assert.equal(row.keywords, "");
  assert.equal(row.upright, PLACEHOLDER_MEANING);
  assert.equal(row.reversed, PLACEHOLDER_MEANING);
  assert.equal(row.imageScaleX, null);
  assert.equal(row.learnUrl, "");
  assert.equal(csvCell("plain"), "plain");
  assert.equal(csvCell('say "hello", friend'), '"say ""hello"", friend"');
  const escaped: ReliquaryCard = { ...row, name: 'Card "光"', upright: 'Meaning, "not" yet — 意味', keywords: "line\nbreak" };
  const csv = cardsCsv([escaped]);
  assert.match(csv, /"Card ""光"""/);
  assert.match(csv, /"Meaning, ""not"" yet — 意味"/);
  assert.match(csv, /"line\nbreak"/);
  assert.equal(csv.startsWith(`${CARDS_CSV_HEADER}\n`), true);
  const settings = neutralDeckSettings("card-back.png");
  assert.equal(settings.cardBack, "card-back.png");
  assert.equal(settings.cardTemplate, null);
  assert.deepEqual(settings.customSuits, []);
  assert.equal(settings.tableImage, null);
  assert.equal(settings.stockBack, null);
  assert.equal(settings.edgeLight, 26);
  assert.equal(settings.cardRadius, 5);
  assert.equal(settings.tableVignette, 18);
  assert.equal("tablePrefs" in settings, false);
  assert.doesNotMatch(JSON.stringify(settings), TAROT);
});

test("confirmation thumbnails stride the photograph and do not allocate its full raster", () => {
  const raster = paint(400, 300, 12);
  const preview = stridePreview(raster, 40);
  assert.ok(preview);
  if (!preview) return;
  assert.ok(preview.width <= 40);
  assert.ok(preview.height <= 40);
  assert.ok(preview.data.length < raster.data.length / 10);
  assert.equal(preview.data[0], 12);
  assert.equal(stridePreview({ width: 8, height: 8, data: new Uint8ClampedArray(4) }), null);
});

test("one photograph without a back is one card", async () => {
  const built = await buildDeck(ids(1));
  assert.equal(built.encodes, 1);
  assert.equal(built.files.has("back/card-back.jpg"), false);
  assert.equal(built.files.has("images/card-001.jpg"), true);
  assert.equal(built.files.has("manifest.json"), false);
  const csv = new TextDecoder().decode(built.files.get("cards.csv"));
  assert.match(csv, /^Card 001,custom,,,Meaning not yet assigned\.,Meaning not yet assigned\.,card-001\.jpg,1,100,,0,0,2,$/m);
  const deck = JSON.parse(new TextDecoder().decode(built.files.get("deck.json"))) as { cardBack: string | null };
  assert.equal(deck.cardBack, null);
});

test("22, 78, reordered, and custom cards stay unassigned", async () => {
  for (const count of [22, 78]) {
    const built = await buildDeck(ids(count));
    assert.equal(built.encodes, count);
    const csv = new TextDecoder().decode(built.files.get("cards.csv"));
    const rows = csv.trim().split("\n").slice(1);
    assert.equal(rows.length, count);
    assert.match(rows[0], /^Card 001,custom,/);
    assert.match(rows[count - 1], new RegExp(`^Card ${String(count).padStart(3, "0")},custom,`));
    assert.doesNotMatch(csv, TAROT);
    assert.equal(built.files.has("deck.json"), true);
    for (const row of rows) {
      const image = row.split(",")[6];
      assert.equal(built.files.has(`images/${image}`), true, image);
    }
  }
  const order = ["source-003", "source-001", "source-002"];
  const layout = partitionCollection(ids(3), order, null);
  assert.deepEqual(layout.faces, order);
  assert.equal(reliquaryEntryName(layout, "source-003", "jpg").filename, "card-001.jpg");
  assert.equal(reliquaryEntryName(layout, "source-001", "jpg").filename, "card-002.jpg");
  assert.equal(reliquaryEntryName(layout, "source-002", "jpg").path, "images/card-003.jpg");
  const built = await buildDeck(ids(3), { cardOrder: order });
  const csv = new TextDecoder().decode(built.files.get("cards.csv"));
  assert.match(csv, /Card 001,custom,,,Meaning not yet assigned\.,Meaning not yet assigned\.,card-001\.jpg,1,100,,0,0,2,/);
  assert.match(csv, /Card 003,custom,,,Meaning not yet assigned\.,Meaning not yet assigned\.,card-003\.jpg,3,100,,0,0,2,/);
  assert.doesNotMatch(csv, /Ace|King|Queen|Page|Fool|Magician/);
});

test("first, last, and explicit backs are one shared image and not a card", async () => {
  const all = ids(79);
  const cases = [
    { backId: all[0], file: "card-back.jpg" },
    { backId: all[78], file: "card-back.jpg" },
    { backId: all[10], file: "card-back.jpg" },
  ];
  for (const item of cases) {
    const built = await buildDeck(all, { backId: item.backId });
    assert.equal(built.encodes, 79);
    assert.ok(built.maxChunk < built.bytes.byteLength / 2);
    assert.ok(built.writes > 79);
    const csv = new TextDecoder().decode(built.files.get("cards.csv"));
    const rows = csv.trim().split("\n").slice(1);
    assert.equal(rows.length, 78);
    assert.equal(rows.some((row) => row.includes("card-back")), false);
    assert.equal(built.files.has(`back/${item.file}`), true);
    assert.equal(built.files.has("images/card-079.jpg"), false);
    const deck = JSON.parse(new TextDecoder().decode(built.files.get("deck.json"))) as { cardBack: string | null; customSuits: string[] };
    assert.equal(deck.cardBack, item.file);
    assert.deepEqual(deck.customSuits, []);
    const edition = JSON.parse(new TextDecoder().decode(built.files.get("threshold-edition.json"))) as { photographs: number; cardFaces: number; sharedBacks: number; archiveEntries: number };
    assert.equal(edition.photographs, 79);
    assert.equal(edition.cardFaces, 78);
    assert.equal(edition.sharedBacks, 1);
    assert.equal(edition.archiveEntries, 82);
    for (const row of rows) {
      const image = row.split(",")[6];
      assert.equal(built.files.has(`images/${image}`), true);
      assert.notEqual(image, deck.cardBack);
    }
  }
});

test("mixed JPEG and PNG keep their extensions, including the back", async () => {
  const sourceIds = ids(3);
  const built = await buildDeck(sourceIds, { backId: sourceIds[2], pngIds: new Set([sourceIds[1], sourceIds[2]]) });
  assert.equal(built.files.has("images/card-001.jpg"), true);
  assert.equal(built.files.has("images/card-002.png"), true);
  assert.equal(built.files.has(`back/${backFilename("png")}`), true);
  assert.equal(built.files.get("images/card-002.png")?.[0], 0x89);
  assert.equal(built.files.get("images/card-001.jpg")?.[0], 0xff);
  const csv = new TextDecoder().decode(built.files.get("cards.csv"));
  assert.match(csv, /card-001\.jpg/);
  assert.match(csv, /card-002\.png/);
  assert.doesNotMatch(csv, /card-back/);
  const deck = JSON.parse(new TextDecoder().decode(built.files.get("deck.json"))) as { cardBack: string };
  assert.equal(deck.cardBack, faceFilename(1, "png").replace("card-001", "card-back"));
});

test("the current TToS parser accepts the fixtures and this is not an installation", async () => {
  if (!existsSync(PARSER)) return;
  const one = await buildDeck(ids(1));
  const major = await buildDeck(ids(22));
  const full = await buildDeck(ids(79), { backId: "source-001" });
  const mixed = await buildDeck(ids(2), { pngIds: new Set(["source-002"]) });
  const escaped = cardsCsv([{ ...reliquaryCardRow(1, "card-001.jpg"), name: 'Card "光"', upright: 'Meaning, "not" yet — 意味' }]);
  const dir = mkdtempSync(join(tmpdir(), "reliquary-"));
  const fixtures = [
    ["one.zip", one.bytes],
    ["major.zip", major.bytes],
    ["full.zip", full.bytes],
    ["mixed.zip", mixed.bytes],
  ] as const;
  for (const [name, bytes] of fixtures) writeFileSync(join(dir, name), bytes);
  const escapedZip = await zipDocuments({
    "cards.csv": new TextEncoder().encode(escaped),
    "deck.json": new TextEncoder().encode(JSON.stringify(neutralDeckSettings(null))),
    "images/card-001.jpg": one.files.get("images/card-001.jpg")!,
  });
  writeFileSync(join(dir, "escaped.zip"), escapedZip);
  const driver = join(dir, "parse.mts");
  writeFileSync(driver, `import { readFileSync } from "node:fs";
import { importDeckFile } from ${JSON.stringify(PARSER)};
const files = process.argv.slice(2);
const out = [];
for (const file of files) {
  const opened = await importDeckFile(new Uint8Array(readFileSync(file)));
  out.push({
    file,
    installed: false,
    installation: "not performed",
    parser: "importDeckFile",
    cards: opened.cards.length,
    warnings: opened.warnings,
    names: opened.cards.map((card) => card.name),
    suits: opened.cards.map((card) => card.suit),
    upright: opened.cards.map((card) => card.upright),
    reversed: opened.cards.map((card) => card.reversed),
    ranks: opened.cards.map((card) => card.rank),
    keywords: opened.cards.map((card) => card.keywords),
    images: opened.cards.map((card) => card.imageName),
    resolved: opened.cards.map((card) => (card.image?.bytes?.byteLength ?? 0) > 0),
    scales: opened.cards.map((card) => card.imageScale),
    scaleX: opened.cards.map((card) => card.imageScaleX ?? null),
    radius: opened.cards.map((card) => card.imageRadius),
    sort: opened.cards.map((card) => card.sortOrder ?? null),
    cardBack: opened.settings?.cardBack ? { name: opened.settings.cardBack.name, bytes: opened.settings.cardBack.bytes.byteLength } : null,
    template: opened.settings?.cardTemplate ?? null,
    customSuits: opened.settings?.customSuits ?? [],
    edge: opened.settings?.edge ?? null,
  });
}
console.log(JSON.stringify(out));
`);
  const run = spawnSync(process.execPath, ["--experimental-strip-types", "--import", "/tmp/ttos/velomere/scripts/register-physical-tests.mjs", driver, ...["one.zip", "major.zip", "full.zip", "mixed.zip", "escaped.zip"].map((name) => join(dir, name))], {
    cwd: "/tmp/ttos/velomere",
    encoding: "utf8",
    timeout: 120000,
  });
  assert.equal(run.status, 0, run.stderr || run.stdout);
  const parsed = JSON.parse(run.stdout) as Array<{ file: string; installed: boolean; cards: number; names: string[]; suits: string[]; upright: string[]; images: string[]; resolved: boolean[]; cardBack: { name: string; bytes: number } | null; template: string | null; customSuits: string[]; radius: number[]; scaleX: Array<number | null>; ranks: string[]; keywords: string[] }>;
  const byName = new Map(parsed.map((item) => [item.file.split("/").pop(), item]));
  const single = byName.get("one.zip");
  assert.equal(single?.installed, false);
  assert.equal(single?.cards, 1);
  assert.deepEqual(single?.names, ["Card 001"]);
  assert.deepEqual(single?.suits, ["custom"]);
  assert.deepEqual(single?.upright, [PLACEHOLDER_MEANING]);
  assert.equal(single?.cardBack, null);
  assert.equal(single?.template, null);
  assert.deepEqual(single?.customSuits, []);
  assert.equal(single?.resolved.every(Boolean), true);
  const arcana = byName.get("major.zip");
  assert.equal(arcana?.cards, 22);
  assert.equal(arcana?.names.some((name) => TAROT.test(name)), false);
  const deck = byName.get("full.zip");
  assert.equal(deck?.cards, 78);
  assert.equal(deck?.cardBack?.name, "card-back.jpg");
  assert.ok((deck?.cardBack?.bytes ?? 0) > 0);
  assert.equal(deck?.images.includes("card-back.jpg"), false);
  assert.equal(deck?.resolved.every(Boolean), true);
  assert.deepEqual(deck?.ranks, Array(78).fill(""));
  assert.deepEqual(deck?.keywords, Array(78).fill(""));
  assert.equal(deck?.radius.every((value) => value === 2), true);
  assert.equal(deck?.scaleX.every((value) => value === null), true);
  const blend = byName.get("mixed.zip");
  assert.deepEqual(blend?.images, ["card-001.jpg", "card-002.png"]);
  const quoted = byName.get("escaped.zip");
  assert.equal(quoted?.names[0], 'Card "光"');
  assert.equal(quoted?.upright[0], 'Meaning, "not" yet — 意味');
  assert.equal(quoted?.installed, false);
});

async function zipDocuments(files: Record<string, Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  const zip = new ZipStream({
    write: async (chunk) => { parts.push(chunk); },
    close: async () => {},
    abort: async () => {},
  });
  for (const [name, bytes] of Object.entries(files)) await zip.add(name, bytes);
  await zip.finish();
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}
