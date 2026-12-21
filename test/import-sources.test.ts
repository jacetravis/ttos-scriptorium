import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import test from "node:test";
import { crc32, zipStore } from "../src/lib/scriptorium/io.ts";
import { filesForImport, imagesInZip, isZipUpload } from "../src/lib/scriptorium/import-sources.ts";

function u16(n: number): number[] {
  return [n & 255, (n >>> 8) & 255];
}
function u32(n: number): number[] {
  return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
}

function deflateZip(name: string, data: Uint8Array): Uint8Array {
  const compressed = deflateRawSync(data);
  const nameBytes = Buffer.from(name);
  const crc = crc32(data);
  const local = Buffer.from([
    ...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(8), ...u16(0), ...u16(0),
    ...u32(crc), ...u32(compressed.length), ...u32(data.length), ...u16(nameBytes.length), ...u16(0),
  ]);
  const localRecord = Buffer.concat([local, nameBytes, compressed]);
  const central = Buffer.from([
    ...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0), ...u16(8), ...u16(0), ...u16(0),
    ...u32(crc), ...u32(compressed.length), ...u32(data.length), ...u16(nameBytes.length), ...u16(0), ...u16(0),
    ...u16(0), ...u16(0), ...u32(0), ...u32(0),
  ]);
  const centralRecord = Buffer.concat([central, nameBytes]);
  const end = Buffer.from([
    ...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(1), ...u16(1),
    ...u32(centralRecord.length), ...u32(localRecord.length), ...u16(0),
  ]);
  return new Uint8Array(Buffer.concat([localRecord, centralRecord, end]));
}

test("a stored zip yields photographs and skips notes", async () => {
  const photo = new Uint8Array([1, 2, 3, 4]);
  const archive = zipStore([
    { name: "folder/card.jpg", data: photo },
    { name: "notes.txt", data: new Uint8Array([9]) },
    { name: "__MACOSX/._card.jpg", data: new Uint8Array([8]) },
  ]);
  const read = await imagesInZip(archive);
  assert.equal(read.images.length, 1);
  assert.equal(read.images[0]?.name, "card.jpg");
  assert.equal(read.images[0]?.type, "image/jpeg");
  assert.deepEqual(read.images[0]?.data, photo);
  assert.equal(read.skipped, 1);
  assert.deepEqual(read.failures, []);
});

test("a deflated zip unpacks the photograph", async () => {
  const photo = new Uint8Array([9, 8, 7, 6, 5, 4, 3]);
  const read = await imagesInZip(deflateZip("shots/one.png", photo));
  assert.equal(read.images.length, 1);
  assert.equal(read.images[0]?.name, "one.png");
  assert.equal(read.images[0]?.type, "image/png");
  assert.deepEqual(read.images[0]?.data, photo);
});

test("filesForImport keeps loose images and expands a zip in order", async () => {
  const archive = zipStore([{ name: "a.webp", data: new Uint8Array([1]) }]);
  const zipped = new File([archive], "photos.zip", { type: "application/zip" });
  const loose = new File([new Uint8Array([2])], "b.png", { type: "image/png" });
  assert.equal(isZipUpload(zipped), true);
  assert.equal(isZipUpload(loose), false);
  const opened = await filesForImport([loose, zipped]);
  assert.deepEqual(opened.files.map((file) => file.name), ["b.png", "a.webp"]);
  assert.equal(await opened.files[1]?.arrayBuffer().then((bytes) => new Uint8Array(bytes)[0]), 1);
});

test("a zip with no photographs is reported and not invented", async () => {
  const archive = zipStore([{ name: "deck.json", data: new Uint8Array([123]) }]);
  const opened = await filesForImport([new File([archive], "empty.zip", { type: "application/zip" })]);
  assert.equal(opened.files.length, 0);
  assert.match(opened.failures.join(" "), /does not contain a JPEG, PNG, or WebP/);
});

test("a file that is not a zip is refused", async () => {
  await assert.rejects(() => imagesInZip(new Uint8Array([1, 2, 3, 4])), /not a zip archive/);
});
