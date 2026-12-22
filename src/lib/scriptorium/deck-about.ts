/** Portable creator note. The Scriptorium copies a note it was given. It does not research or invent one. */
export const ABOUT_SCHEMA = "ttos-deck-about/1";

type AboutOrigin = "creator" | "summary";
type CreatorRole = "author" | "artist" | "contributor" | "publisher";
type LinkKind = "website" | "youtube" | "instagram" | "tiktok" | "facebook" | "kickstarter" | "patreon" | "store" | "other";
type ContactKind = "email" | "page" | "other";
type PurchaseTier = "direct" | "crowdfunding" | "publisher" | "retailer";

type AboutCreator = { id: string; name: string; role: CreatorRole; roleLabel?: string; portraitUrl?: string; biography?: string; biographyOrigin?: AboutOrigin };
type AboutDeckInfo = { title?: string; description?: string; descriptionOrigin?: AboutOrigin; inspiration?: string; tradition?: string; published?: string; edition?: string; cardCount?: number | null; companions?: string; guidebook?: string };
type AboutLink = { id: string; kind: LinkKind; url: string; label?: string };
type AboutContact = { id: string; kind: ContactKind; value: string; label?: string };
type AboutPurchase = { id: string; tier: PurchaseTier; url: string; label?: string };
type AboutSource = { url: string; verifiedOn?: string; note?: string };
type DeckAbout = { schema: typeof ABOUT_SCHEMA; creators: AboutCreator[]; deck: AboutDeckInfo; links: AboutLink[]; contacts: AboutContact[]; purchaseLinks: AboutPurchase[]; sources: AboutSource[] };

const ROLES = new Set<CreatorRole>(["author", "artist", "contributor", "publisher"]);
const LINK_KINDS = new Set<LinkKind>(["website", "youtube", "instagram", "tiktok", "facebook", "kickstarter", "patreon", "store", "other"]);
const CONTACT_KINDS = new Set<ContactKind>(["email", "page", "other"]);
const TIERS = new Set<PurchaseTier>(["direct", "crowdfunding", "publisher", "retailer"]);

function emptyAbout(): DeckAbout {
  return { schema: ABOUT_SCHEMA, creators: [], deck: {}, links: [], contacts: [], purchaseLinks: [], sources: [] };
}

function clip(value: unknown, max: number): string {
  return typeof value === "string" ? value.replaceAll("\u0000", "").trim().slice(0, max) : "";
}

function originOf(value: unknown): AboutOrigin | undefined {
  return value === "summary" || value === "creator" ? value : undefined;
}

function cleanWebsite(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2000) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!url.hostname || (!url.hostname.includes(".") && url.hostname !== "localhost")) return null;
  return url.toString();
}

function safeHttp(value: unknown): string | null {
  const text = clip(value, 2000);
  const url = text ? cleanWebsite(text) : null;
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host === "0.0.0.0" || host === "::1") return null;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return null;
  if (host.includes(":")) return null;
  return url;
}

function emailOf(value: unknown): string | null {
  const text = clip(value, 200);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return null;
  if (/^[a-z]+:/i.test(text)) return null;
  return text;
}

function idOf(value: unknown, fallback: string): string {
  const text = clip(value, 40);
  return /^[A-Za-z0-9_-]{1,40}$/.test(text) ? text : fallback;
}

function dateOf(value: unknown): string | undefined {
  const text = clip(value, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : undefined;
}

function isAboutEmpty(about: DeckAbout | null | undefined): boolean {
  if (!about) return true;
  const deck = about.deck ?? {};
  const deckText = [deck.title, deck.description, deck.inspiration, deck.tradition, deck.published, deck.edition, deck.companions, deck.guidebook].some(Boolean);
  return about.creators.length === 0 && !deckText && deck.cardCount == null && about.links.length === 0 && about.contacts.length === 0 && about.purchaseLinks.length === 0 && about.sources.length === 0;
}

export function parseDeckAbout(value: unknown): { about: DeckAbout | null; warning: string | null } {
  if (value == null || value === "") return { about: null, warning: null };
  let raw = value;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return { about: null, warning: "about.json could not be read. The cards were not changed." };
    }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { about: null, warning: "about.json could not be read. The cards were not changed." };
  }
  const record = raw as Record<string, unknown>;
  if (record.schema != null && record.schema !== ABOUT_SCHEMA) {
    return { about: null, warning: "about.json uses an unrecognized note. It was left out. The cards were not changed." };
  }
  const creators = Array.isArray(record.creators) ? record.creators.slice(0, 24) : [];
  const links = Array.isArray(record.links) ? record.links.slice(0, 24) : [];
  const contacts = Array.isArray(record.contacts) ? record.contacts.slice(0, 24) : [];
  const purchases = Array.isArray(record.purchaseLinks) ? record.purchaseLinks.slice(0, 12) : [];
  const sources = Array.isArray(record.sources) ? record.sources.slice(0, 24) : [];
  const deckRaw = record.deck && typeof record.deck === "object" && !Array.isArray(record.deck) ? record.deck as Record<string, unknown> : {};
  const about = emptyAbout();
  creators.forEach((item, index) => {
    if (!item || typeof item !== "object") return;
    const row = item as Record<string, unknown>;
    const name = clip(row.name, 200);
    if (!name) return;
    const role = ROLES.has(row.role as CreatorRole) ? row.role as CreatorRole : "contributor";
    const creator: AboutCreator = { id: idOf(row.id, `creator-${index + 1}`), name, role };
    const roleLabel = clip(row.roleLabel, 80);
    const portrait = safeHttp(row.portraitUrl);
    const biography = clip(row.biography, 4000);
    if (roleLabel) creator.roleLabel = roleLabel;
    if (portrait) creator.portraitUrl = portrait;
    if (biography) {
      creator.biography = biography;
      const origin = originOf(row.biographyOrigin);
      if (origin) creator.biographyOrigin = origin;
    }
    about.creators.push(creator);
  });
  const title = clip(deckRaw.title, 200);
  const description = clip(deckRaw.description, 4000);
  const inspiration = clip(deckRaw.inspiration, 4000);
  const tradition = clip(deckRaw.tradition, 200);
  const published = clip(deckRaw.published, 40);
  const edition = clip(deckRaw.edition, 80);
  const companions = clip(deckRaw.companions, 500);
  const guidebook = clip(deckRaw.guidebook, 500);
  if (title) about.deck.title = title;
  if (description) {
    about.deck.description = description;
    const origin = originOf(deckRaw.descriptionOrigin);
    if (origin) about.deck.descriptionOrigin = origin;
  }
  if (inspiration) about.deck.inspiration = inspiration;
  if (tradition) about.deck.tradition = tradition;
  if (published) about.deck.published = published;
  if (edition) about.deck.edition = edition;
  if (typeof deckRaw.cardCount === "number" && Number.isInteger(deckRaw.cardCount) && deckRaw.cardCount >= 0 && deckRaw.cardCount <= 2000) about.deck.cardCount = deckRaw.cardCount;
  if (companions) about.deck.companions = companions;
  if (guidebook) about.deck.guidebook = guidebook;
  links.forEach((item, index) => {
    if (!item || typeof item !== "object") return;
    const row = item as Record<string, unknown>;
    const url = safeHttp(row.url);
    if (!url) return;
    const kind = LINK_KINDS.has(row.kind as LinkKind) ? row.kind as LinkKind : "other";
    const link: AboutLink = { id: idOf(row.id, `link-${index + 1}`), kind, url };
    const label = clip(row.label, 120);
    if (label) link.label = label;
    about.links.push(link);
  });
  contacts.forEach((item, index) => {
    if (!item || typeof item !== "object") return;
    const row = item as Record<string, unknown>;
    const kind = CONTACT_KINDS.has(row.kind as ContactKind) ? row.kind as ContactKind : "other";
    const value = kind === "email" ? emailOf(row.value) : kind === "page" ? safeHttp(row.value) : clip(row.value, 200);
    if (!value) return;
    const contact: AboutContact = { id: idOf(row.id, `contact-${index + 1}`), kind, value };
    const label = clip(row.label, 120);
    if (label) contact.label = label;
    about.contacts.push(contact);
  });
  purchases.forEach((item, index) => {
    if (!item || typeof item !== "object") return;
    const row = item as Record<string, unknown>;
    const url = safeHttp(row.url);
    if (!url || !TIERS.has(row.tier as PurchaseTier)) return;
    const purchase: AboutPurchase = { id: idOf(row.id, `purchase-${index + 1}`), tier: row.tier as PurchaseTier, url };
    const label = clip(row.label, 120);
    if (label) purchase.label = label;
    about.purchaseLinks.push(purchase);
  });
  sources.forEach((item) => {
    if (!item || typeof item !== "object") return;
    const row = item as Record<string, unknown>;
    const url = safeHttp(row.url);
    if (!url) return;
    const source: AboutSource = { url };
    const verifiedOn = dateOf(row.verifiedOn);
    const note = clip(row.note, 200);
    if (verifiedOn) source.verifiedOn = verifiedOn;
    if (note) source.note = note;
    about.sources.push(source);
  });
  return { about: isAboutEmpty(about) ? null : about, warning: null };
}

/** Canonical sidecar text, or nothing. Unknown fields and unsafe links are not copied forward. */
export function acceptDeckAbout(value: unknown): { json: string | null; warning: string | null } {
  const parsed = parseDeckAbout(value);
  if (!parsed.about) return { json: null, warning: parsed.warning };
  return { json: `${JSON.stringify(parsed.about, null, 2)}\n`, warning: null };
}

export function reliquaryAboutEntry(json: string | null | undefined): { name: "about.json"; bytes: Uint8Array } | null {
  if (!json) return null;
  const accepted = acceptDeckAbout(json);
  if (!accepted.json) return null;
  return { name: "about.json", bytes: new TextEncoder().encode(accepted.json) };
}
