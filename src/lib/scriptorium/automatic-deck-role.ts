/** Original archive names decide the shared back. Collision-safe local names do not.
 * The ZIP decoder still owns eligibility, CRC, limits, and path checks.
 */
export type InputEntry = {
  entryId: string;
  originalPath: string;
  sourceId: string | null;
};

export type BackStatus = "absent" | "designated" | "ambiguous" | "unavailable";

export function isNamedBack(originalPath: string): boolean {
  const basename = originalPath.replaceAll("\\", "/").split("/").at(-1) ?? "";
  return /^back\.(?:jpe?g|png|webp)$/i.test(basename);
}

export function resolveNamedBack(entries: readonly InputEntry[]) {
  const candidates = entries.filter((entry) => isNamedBack(entry.originalPath));
  const candidateIds = candidates.map((entry) => entry.entryId);
  const reservedSourceIds = candidates.flatMap((entry) => (entry.sourceId ? [entry.sourceId] : []));
  const status: BackStatus = candidates.length === 0 ? "absent" : candidates.length > 1 ? "ambiguous" : candidates[0].sourceId ? "designated" : "unavailable";
  return {
    status,
    candidateIds,
    reservedSourceIds,
    sharedBackSourceId: status === "designated" ? candidates[0].sourceId : null,
  };
}

/** Faces come from photographs that were actually written. A reserved back is never a face. */
export function finalLayout(entries: readonly InputEntry[], deliveredIds: ReadonlySet<string>) {
  const back = resolveNamedBack(entries);
  const reserved = new Set(back.reservedSourceIds);
  const sharedBackSourceId = back.sharedBackSourceId && deliveredIds.has(back.sharedBackSourceId) ? back.sharedBackSourceId : null;
  const status: BackStatus = back.status === "designated" && !sharedBackSourceId ? "unavailable" : back.status;
  const faces = entries.flatMap((entry) => (entry.sourceId && !reserved.has(entry.sourceId) && deliveredIds.has(entry.sourceId) ? [entry.sourceId] : []));
  const quarantined = back.reservedSourceIds.filter((id) => deliveredIds.has(id) && id !== sharedBackSourceId);
  const unresolved = entries.filter((entry) => !entry.sourceId || !deliveredIds.has(entry.sourceId)).map((entry) => entry.entryId);
  return {
    ...back,
    status,
    sharedBackSourceId,
    faces,
    quarantined,
    unresolved,
    ready: faces.length > 0 && (status === "absent" || status === "designated") && unresolved.length === 0,
  };
}
