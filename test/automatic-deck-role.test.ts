import assert from "node:assert/strict";
import test from "node:test";
import { finalLayout, isNamedBack, resolveNamedBack } from "../src/lib/scriptorium/automatic-deck-role.ts";
import { forgeOutputPolicy } from "../src/lib/scriptorium/output-policy.ts";
import { cardsCsv, neutralDeckSettings, partitionCollection, reliquaryCardRow, reliquaryEntryName } from "../src/lib/scriptorium/reliquary.ts";

const entry = (originalPath: string, sourceId: string | null, entryId = originalPath) => ({ originalPath, sourceId, entryId });

test("exact basename and supported extensions only", () => {
  for (const path of ["back.jpg", "BACK.PNG", "folder/Back.JPEG", "folder\\back.webp"]) assert.equal(isNamedBack(path), true, path);
  for (const path of ["back-2.jpg", "backside.png", "card-back.jpg", "back.jpg.exe", "back", "back.jpg/face.jpg", "back.pdf", " back.jpg"]) assert.equal(isNamedBack(path), false, path);
});

test("single back at arbitrary position, source order retained", () => {
  const entries = [entry("001.jpg", "a"), entry("back.png", "b"), entry("003.jpg", "c")];
  const layout = finalLayout(entries, new Set(["a", "b", "c"]));
  assert.deepEqual(layout.faces, ["a", "c"]);
  assert.equal(layout.sharedBackSourceId, "b");
  assert.equal(layout.ready, true);
  const native = partitionCollection(["a", "b", "c"], [], layout.sharedBackSourceId);
  assert.deepEqual(native.faces, ["a", "c"]);
  assert.equal(reliquaryEntryName(native, "b", "jpg").path, "back/card-back.jpg");
  assert.equal(reliquaryEntryName(native, "c", "jpg").faceNumber, 2);
  const csv = cardsCsv(native.faces.map((id, index) => reliquaryCardRow(index + 1, reliquaryEntryName(native, id, "jpg").filename)));
  assert.equal(csv.trim().split("\n").length, 3);
  assert.equal(csv.includes("card-back"), false);
  assert.equal(neutralDeckSettings("card-back.jpg").cardBack, "card-back.jpg");
});

test("duplicate paths before collision renaming reserve both", () => {
  const entries = [entry("back.jpg", "b1", "zip:0"), entry("back.jpg", "b2", "zip:1"), entry("face.jpg", "f")];
  const layout = finalLayout(entries, new Set(["b1", "b2", "f"]));
  assert.equal(layout.status, "ambiguous");
  assert.deepEqual(layout.quarantined, ["b1", "b2"]);
  assert.deepEqual(layout.faces, ["f"]);
  assert.equal(layout.ready, false);
});

test("a missing named back is not guessed from a renamed file", () => {
  const policy = forgeOutputPolicy({ sources: [{ id: "a", originalPath: "one.jpg" }, { id: "b" }], stem: "Labyrinth" });
  assert.equal(policy.backStatus, "absent");
  assert.equal(policy.sharedBackSourceId, null);
  assert.equal(policy.filename, "Labyrinth-TToS.zip");
  assert.equal(policy.includeOriginals, false);
  const named = forgeOutputPolicy({ sources: [{ id: "face", originalPath: "cards/one.jpg", entryId: "zip:0" }, { id: "back", originalPath: "nested/BACK.jpeg", entryId: "zip:4" }], stem: "Labyrinth.zip" });
  assert.equal(named.backStatus, "designated");
  assert.equal(named.sharedBackSourceId, "back");
  assert.deepEqual(named.reservedSourceIds, ["back"]);
  const ambiguous = forgeOutputPolicy({ sources: [{ id: "a", originalPath: "a/back.jpg", entryId: "zip:0" }, { id: "b", originalPath: "b/BACK.png", entryId: "zip:1" }, { id: "f", originalPath: "face.jpg", entryId: "zip:2" }] });
  assert.equal(ambiguous.backStatus, "ambiguous");
  assert.equal(ambiguous.sharedBackSourceId, null);
  assert.deepEqual(ambiguous.reservedSourceIds, ["a", "b"]);
});
