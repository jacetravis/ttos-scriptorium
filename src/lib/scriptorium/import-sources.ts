import { crc32 } from "./io.ts";
import { acceptDeckAbout } from "./deck-about.ts";
import type { ImportCensusEntry } from "./types.ts";

/**
 * Photographs, or one zip that contains them.
 * Image MIME types are omitted on purpose: on Android they open the photo picker, which cannot select a zip.
 * The photo-library control keeps image MIME types.
 */
export const PHOTO_ACCEPT = ".jpg,.jpeg,.png,.webp,.zip,application/zip,application/x-zip-compressed";
export const LIBRARY_ACCEPT = "image/jpeg,image/png,image/webp,image/*";
/** Diagnostic import. A zip only, so the phone does not open the photo picker. */
export const ZIP_ACCEPT = ".zip,application/zip,application/x-zip-compressed";

const IMAGE_EXT = new Set(["jpg", "jpeg", "png", "webp"]);
const ENTRY_BYTE_LIMIT = 40 * 1024 * 1024;
const ARCHIVE_BYTE_LIMIT = 1024 * 1024 * 1024;
const IMAGE_LIMIT = 2000;

export type ZipImage = { name: string; type: string; data: Uint8Array; originalPath: string; ordinal: number; entryId: string };

export type ZipRead = { images: ZipImage[]; skipped: number; failures: string[]; census: ImportCensusEntry[]; censusComplete: boolean; aboutText: string | null; aboutNote: string | null };

export function isZipUpload(file: { name: string; type?: string }): boolean {
  const name = file.name.toLowerCase();
  const type = (file.type ?? "").toLowerCase();
  return name.endsWith(".zip") || type === "application/zip" || type === "application/x-zip-compressed";
}

function extensionOf(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : "";
}

function mimeFor(ext: string): string {
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  return "image/jpeg";
}

function basenameOf(name: string): string {
  const parts = name.split(/[/\\]/).filter((part) => part && part !== "." && part !== "..");
  return parts.at(-1) ?? "image";
}

function ignoredEntry(name: string): boolean {
  const parts = name.split(/[/\\]/).filter(Boolean);
  if (parts.some((part) => part === "__MACOSX" || part === ".DS_Store")) return true;
  const base = parts.at(-1) ?? "";
  if (!base || base.startsWith(".") || base.startsWith("._")) return true;
  if (name.endsWith("/")) return true;
  return false;
}

function bytesCopy(data: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(data.byteLength);
  new Uint8Array(copy).set(data);
  return copy;
}

function u16(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function u32(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function findEocd(bytes: Uint8Array): number {
  const start = Math.max(0, bytes.length - 22 - 65535);
  for (let offset = bytes.length - 22; offset >= start; offset--) {
    if (u32(bytes, offset) === 0x06054b50) return offset;
  }
  return -1;
}

async function inflateLimited(data: Uint8Array, limit: number): Promise<Uint8Array> {
  if (typeof DecompressionStream !== "function") throw new Error("This browser cannot open a compressed zip.");
  const stream = new Blob([bytesCopy(data)]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const step = await reader.read();
      if (step.done) break;
      const value = step.value;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        throw new Error("larger than 40 MB");
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof Error && error.message === "larger than 40 MB") throw error;
    throw new Error("could not be unpacked");
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function decodeName(bytes: Uint8Array, utf8: boolean): string {
  try {
    return new TextDecoder(utf8 ? "utf-8" : "utf-8", { fatal: utf8 }).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

/**
 * Photographs inside a zip. Non-images, macOS sidecars, and directories are skipped.
 * Bytes are copied out of the archive. Nothing is written to disk.
 */
export async function imagesInZip(bytes: Uint8Array, onProgress?: (message: string) => void): Promise<ZipRead> {
  if (bytes.byteLength < 22 || findEocd(bytes) < 0) throw new Error("That file is not a zip archive.");
  const eocd = findEocd(bytes);
  if (u16(bytes, eocd + 4) !== 0 || u16(bytes, eocd + 6) !== 0) throw new Error("Split zip archives are not supported.");
  const count = u16(bytes, eocd + 10);
  const directoryOffset = u32(bytes, eocd + 16);
  if (count === 0xffff || directoryOffset === 0xffffffff) throw new Error("That zip is too large to open here.");
  const images: ZipImage[] = [];
  const failures: string[] = [];
  const census: ImportCensusEntry[] = [];
  const used = new Set<string>();
  let skipped = 0;
  let unpacked = 0;
  let censusComplete = true;
  let aboutText: string | null = null;
  let aboutNote: string | null = null;
  let cursor = directoryOffset;
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > bytes.length || u32(bytes, cursor) !== 0x02014b50) throw new Error("That zip is incomplete.");
    const flags = u16(bytes, cursor + 8);
    const method = u16(bytes, cursor + 10);
    const compressedSize = u32(bytes, cursor + 20);
    const uncompressedSize = u32(bytes, cursor + 24);
    const nameLength = u16(bytes, cursor + 28);
    const extraLength = u16(bytes, cursor + 30);
    const commentLength = u16(bytes, cursor + 32);
    const localOffset = u32(bytes, cursor + 42);
    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
    const name = decodeName(nameBytes, (flags & 0x800) !== 0);
    const expectedCrc = u32(bytes, cursor + 16);
    cursor += 46 + nameLength + extraLength + commentLength;
    if (ignoredEntry(name)) continue;
    const base = basenameOf(name);
    if (base.toLowerCase() === "about.json") {
      if (aboutText) {
        aboutNote = "More than one about.json was found. The first note was kept.";
        continue;
      }
      if ((flags & 1) !== 0) {
        aboutNote = "about.json is encrypted and was not copied.";
        continue;
      }
      if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff || uncompressedSize > 200_000 || (method === 0 && compressedSize > 200_000)) {
        aboutNote = "about.json is too large and was not copied.";
        continue;
      }
      if (method !== 0 && method !== 8) {
        aboutNote = "about.json uses an unsupported zip method and was not copied.";
        continue;
      }
      if (localOffset + 30 > bytes.length || u32(bytes, localOffset) !== 0x04034b50) throw new Error("That zip is incomplete.");
      const noteName = u16(bytes, localOffset + 26);
      const noteExtra = u16(bytes, localOffset + 28);
      const noteStart = localOffset + 30 + noteName + noteExtra;
      const noteEnd = noteStart + compressedSize;
      if (noteEnd > bytes.length) throw new Error("That zip is incomplete.");
      try {
        const slice = bytes.subarray(noteStart, noteEnd);
        const data = method === 0 ? slice.slice() : await inflateLimited(slice, 200_000);
        if (data.byteLength > 200_000) aboutNote = "about.json is too large and was not copied.";
        else aboutText = new TextDecoder().decode(data);
      } catch {
        aboutNote = "about.json could not be read. The cards were not changed.";
      }
      continue;
    }
    const ext = extensionOf(name);
    if (!IMAGE_EXT.has(ext)) {
      skipped += 1;
      continue;
    }
    if ((flags & 1) !== 0) {
      failures.push(`${basenameOf(name)} is encrypted and was not unpacked.`);
      census.push({ entryId: `zip:${index}`, originalPath: name, ordinal: index, filename: null, sourceId: null, status: "unpack-failed", reason: "encrypted" });
      continue;
    }
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
      failures.push(`${basenameOf(name)} is too large to open here.`);
      census.push({ entryId: `zip:${index}`, originalPath: name, ordinal: index, filename: null, sourceId: null, status: "unpack-failed", reason: "zip64" });
      continue;
    }
    if (uncompressedSize > ENTRY_BYTE_LIMIT || (method === 0 && compressedSize > ENTRY_BYTE_LIMIT)) {
      failures.push(`${basenameOf(name)} is over 40 MB and was not imported.`);
      census.push({ entryId: `zip:${index}`, originalPath: name, ordinal: index, filename: null, sourceId: null, status: "unpack-failed", reason: "over-40mb" });
      continue;
    }
    if (method !== 0 && method !== 8) {
      failures.push(`${basenameOf(name)} uses an unsupported zip method and was not unpacked.`);
      census.push({ entryId: `zip:${index}`, originalPath: name, ordinal: index, filename: null, sourceId: null, status: "unpack-failed", reason: "unsupported-method" });
      continue;
    }
    if (images.length >= IMAGE_LIMIT) {
      failures.push(`Only the first ${IMAGE_LIMIT} photographs in a zip are imported.`);
      censusComplete = false;
      census.push({ entryId: `zip:${index}`, originalPath: name, ordinal: index, filename: null, sourceId: null, status: "limit", reason: "image-limit" });
      break;
    }
    if (localOffset + 30 > bytes.length || u32(bytes, localOffset) !== 0x04034b50) throw new Error("That zip is incomplete.");
    const localName = u16(bytes, localOffset + 26);
    const localExtra = u16(bytes, localOffset + 28);
    const dataStart = localOffset + 30 + localName + localExtra;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > bytes.length) throw new Error("That zip is incomplete.");
    onProgress?.(`Opening photograph ${images.length + 1} from the zip`);
    let data: Uint8Array;
    try {
      const slice = bytes.subarray(dataStart, dataEnd);
      data = method === 0 ? slice.slice() : await inflateLimited(slice, ENTRY_BYTE_LIMIT);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "could not be unpacked";
      failures.push(`${basenameOf(name)} ${reason}.`);
      census.push({ entryId: `zip:${index}`, originalPath: name, ordinal: index, filename: null, sourceId: null, status: "unpack-failed", reason });
      continue;
    }
    if (data.byteLength > ENTRY_BYTE_LIMIT) {
      failures.push(`${basenameOf(name)} is over 40 MB and was not imported.`);
      census.push({ entryId: `zip:${index}`, originalPath: name, ordinal: index, filename: null, sourceId: null, status: "unpack-failed", reason: "over-40mb" });
      continue;
    }
    if (uncompressedSize !== 0 && data.byteLength !== uncompressedSize) {
      failures.push(`${basenameOf(name)} unpacked to an unexpected size and was not imported.`);
      census.push({ entryId: `zip:${index}`, originalPath: name, ordinal: index, filename: null, sourceId: null, status: "unpack-failed", reason: "size-mismatch" });
      continue;
    }
    if (expectedCrc !== 0 && crc32(data) !== expectedCrc) {
      failures.push(`${basenameOf(name)} did not match its checksum and was not imported.`);
      census.push({ entryId: `zip:${index}`, originalPath: name, ordinal: index, filename: null, sourceId: null, status: "unpack-failed", reason: "checksum" });
      continue;
    }
    unpacked += data.byteLength;
    if (unpacked > ARCHIVE_BYTE_LIMIT) {
      failures.push("The zip is larger than 1 GB uncompressed. Later photographs were not imported.");
      censusComplete = false;
      census.push({ entryId: `zip:${index}`, originalPath: name, ordinal: index, filename: null, sourceId: null, status: "limit", reason: "archive-byte-limit" });
      break;
    }
    let filename = basenameOf(name);
    const key = filename.toLowerCase();
    if (used.has(key)) {
      const dot = filename.lastIndexOf(".");
      const stem = dot > 0 ? filename.slice(0, dot) : filename;
      const suffix = dot > 0 ? filename.slice(dot) : "";
      let n = 2;
      while (used.has(`${stem}-${n}${suffix}`.toLowerCase())) n += 1;
      filename = `${stem}-${n}${suffix}`;
    }
    used.add(filename.toLowerCase());
    const entryId = `zip:${index}`;
    census.push({ entryId, originalPath: name, ordinal: index, filename, sourceId: null, status: "imported", reason: null });
    images.push({ name: filename, type: mimeFor(ext), data, originalPath: name, ordinal: index, entryId });
  }
  return { images, skipped, failures, census, censusComplete, aboutText, aboutNote };
}

export async function filesForImport(files: File[], onProgress?: (message: string) => void): Promise<{ files: File[]; notices: string[]; failures: string[]; census: ImportCensusEntry[]; origins: ImportCensusEntry[]; censusComplete: boolean; stem: string | null; aboutJson: string | null }> {
  const opened: File[] = [];
  const origins: ImportCensusEntry[] = [];
  const notices: string[] = [];
  const failures: string[] = [];
  const census: ImportCensusEntry[] = [];
  let censusComplete = true;
  let stem: string | null = null;
  let aboutText: string | null = null;
  for (const file of files) {
    if (!isZipUpload(file)) {
      opened.push(file);
      origins.push({ entryId: `file:${opened.length}`, originalPath: file.name, ordinal: opened.length - 1, filename: file.name, sourceId: null, status: "imported", reason: null });
      continue;
    }
    onProgress?.(`Opening ${file.name}`);
    if (!stem) stem = file.name.replace(/\.zip$/i, "");
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const read = await imagesInZip(bytes, onProgress);
      if (read.aboutNote) notices.push(`${file.name}: ${read.aboutNote}`);
      if (read.aboutText) {
        if (aboutText) notices.push(`${file.name}: another about.json was left out. The first note was kept.`);
        else aboutText = read.aboutText;
      }
      if (!read.censusComplete) censusComplete = false;
      if (!read.images.length && !read.failures.length) {
        failures.push(`${file.name} does not contain a JPEG, PNG, or WebP.`);
      }
      if (read.skipped) notices.push(`${file.name}: left ${read.skipped} file${read.skipped === 1 ? "" : "s"} that ${read.skipped === 1 ? "is" : "are"} not a photograph.`);
      failures.push(...read.failures.map((item) => `${file.name}: ${item}`));
      census.push(...read.census);
      for (const image of read.images) {
        opened.push(new File([bytesCopy(image.data)], image.name, { type: image.type }));
        const origin = read.census.find((entry) => entry.entryId === image.entryId);
        if (origin) origins.push(origin);
      }
    } catch (error) {
      failures.push(`${file.name}: ${error instanceof Error ? error.message : "could not be opened"}`);
      censusComplete = false;
    }
  }
  const accepted = aboutText ? acceptDeckAbout(aboutText) : { json: null, warning: null };
  if (accepted.warning) notices.push(accepted.warning);
  if (accepted.json) notices.push("about.json will be copied into the Reliquary deck. It was not rewritten.");
  return { files: opened, notices, failures, census, origins, censusComplete, stem, aboutJson: accepted.json };
}
