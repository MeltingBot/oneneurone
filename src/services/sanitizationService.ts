// ─── Sanitization Service ─────────────────────────────────────
//
// GDPR pseudonymization layer for cloud LLM providers.
// Replaces PII (names, emails, phones, addresses) with typed
// pseudonyms before sending to cloud, then reverses the mapping
// in the LLM response. Ephemeral maps — never persisted.

import { loadPrompt } from './promptsLibrary.ts';
import type {
  GraphContext,
  SanitizationMode,
  SanitizeMap,
  SerializedElement,
  SerializedLink,
  SerializedComment,
  GraphMetrics,
  TimelineEntry,
} from '../types/neurone.ts';

// ─── PII detection patterns ─────────────────────────────────

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^[+]?[\d\s\-.()\u00a0]{7,}$/;
const IBAN_RE = /^[A-Z]{2}\d{2}[A-Z0-9]{4,}/;
// Dates as the context builder formats them ("2026-05-04", "2026-10-12 11:20"):
// digits and dashes, so PHONE_RE / PHONE_INLINE_RE would take them for numbers
const DATE_LIKE_RE = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}(?::\d{2})?)?$/;
// Company registry identifiers: matched on the key before the value patterns,
// a SIREN "923 456 781" otherwise passes for a phone number
const COMPANY_ID_KEY_RE = /^(siren|siret|rcs|kbis)$/;

// Inline PII patterns (unanchored, for free-text scanning)
const EMAIL_INLINE_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
// A standard French mobile number has 5 groups of 2 digits (06 12 34 56 78) — the
// previous pattern capped at 4 groups and silently truncated the last one, leaving
// its digits dangling in clear text after the pseudonym token.
const PHONE_INLINE_RE = /(?:\+\d{1,3}[\s.-]?)?\(?\d{2,4}\)?(?:[\s.-]?\d{2,4}){2,4}/g;
const IBAN_INLINE_RE = /\b[A-Z]{2}\d{2}[\s]?[A-Z0-9]{4}[\s]?[A-Z0-9]{4}[\s]?[A-Z0-9]{4}(?:[\s]?[A-Z0-9]{1,4}){0,5}\b/g;

// Keyword fragments per category, matched with `includes()` on the
// lowercase property key. Covers the plugin's 11 languages
// (fr, en, es, de, ca, eu, it, pl, pt, ua, nl).
const KEY_FRAGMENTS: Record<string, PseudoCategory> = {
  // ── email ──
  mail: 'email', email: 'email', courriel: 'email', correo: 'email',
  correu: 'email', 'пошта': 'email', posta: 'email',
  // ── telephone ──
  tel: 'telephone', phone: 'telephone', fax: 'telephone', mobile: 'telephone',
  mobil: 'telephone', movil: 'telephone', 'móvil': 'telephone',
  portable: 'telephone', gsm: 'telephone', whatsapp: 'telephone',
  numero: 'telephone', 'numéro': 'telephone', handy: 'telephone',
  cellulare: 'telephone', 'telemóvel': 'telephone', telemovel: 'telephone',
  'komórka': 'telephone', komorka: 'telephone', mobiel: 'telephone',
  'телефон': 'telephone',
  // ── adresse ──
  adresse: 'adresse', address: 'adresse', domicile: 'adresse',
  residence: 'adresse', 'résidence': 'adresse', rue: 'adresse', street: 'adresse',
  direccion: 'adresse', 'dirección': 'adresse', 'adreça': 'adresse', adreca: 'adresse',
  indirizzo: 'adresse', 'endereço': 'adresse', endereco: 'adresse',
  adres: 'adresse', anschrift: 'adresse', wohnort: 'adresse',
  'адреса': 'adresse', helbide: 'adresse',
  // ── iban / compte ──
  iban: 'iban', bic: 'iban', compte: 'iban', account: 'iban',
  konto: 'iban', cuenta: 'iban', conto: 'iban', conta: 'iban',
  rekening: 'iban', 'рахунок': 'iban', kontu: 'iban',
  // ── document d'identite ──
  passeport: 'document', passport: 'document', pasaporte: 'document',
  passaporto: 'document', passaporte: 'document', paszport: 'document',
  reisepass: 'document', paspoort: 'document', 'паспорт': 'document',
  'identité': 'document', identity: 'document', identidad: 'document',
  identita: 'document', ausweis: 'document', 'dowód': 'document', dowod: 'document',
  ssn: 'document', nir: 'document', dni: 'document',
  // ── vehicule ──
  plaque: 'vehicule', plate: 'vehicule', immatriculation: 'vehicule',
  registration: 'vehicule', matricula: 'vehicule', 'matrícula': 'vehicule',
  targa: 'vehicule', kennzeichen: 'vehicule', rejestracj: 'vehicule',
  kenteken: 'vehicule',
  // ── naissance (mappe sur element : pseudonymise sans categorie dediee) ──
  naissance: 'element', birth: 'element', dob: 'element',
  nacimiento: 'element', nascita: 'element', nascimento: 'element',
  urodz: 'element', geburt: 'element', geboorte: 'element', geboren: 'element',
  naixement: 'element', jaiotz: 'element', 'народження': 'element',
};

// Short/ambiguous key tokens matched EXACTLY (startsWith would fire on
// unrelated words: "né" → "négociation").
const EXACT_KEY_TOKENS: Record<string, PseudoCategory> = {
  'né': 'element', 'née': 'element', nee: 'element',
  nato: 'element', nata: 'element', nacido: 'element', nascido: 'element',
};

// ─── Tag → category mapping ─────────────────────────────────

type PseudoCategory =
  | 'personne' | 'organisation' | 'lieu' | 'vehicule'
  | 'telephone' | 'email' | 'document' | 'compte'
  | 'adresse' | 'iban' | 'analyste' | 'enquete' | 'element' | 'identifiant';

const TAG_TO_CATEGORY: Record<string, PseudoCategory> = {
  personne: 'personne', person: 'personne', suspect: 'personne',
  témoin: 'personne', witness: 'personne', victime: 'personne', victim: 'personne',
  organisation: 'organisation', organization: 'organisation',
  entreprise: 'organisation', company: 'organisation', association: 'organisation',
  société: 'organisation', societe: 'organisation',
  lieu: 'lieu', place: 'lieu', location: 'lieu',
  vehicule: 'vehicule', véhicule: 'vehicule', vehicle: 'vehicule',
  telephone: 'telephone', téléphone: 'telephone', phone: 'telephone',
  email: 'email', mail: 'email',
  document: 'document',
  compte: 'compte', account: 'compte',
};

const CATEGORY_PREFIX: Record<PseudoCategory, string> = {
  personne: 'PERSONNE',
  organisation: 'ORGANISATION',
  lieu: 'LIEU',
  vehicule: 'VEHICULE',
  telephone: 'TEL',
  email: 'EMAIL',
  document: 'DOCUMENT',
  compte: 'COMPTE',
  adresse: 'ADRESSE',
  iban: 'IBAN',
  analyste: 'ANALYSTE',
  enquete: 'ENQUETE',
  element: 'ELEMENT',
  identifiant: 'IDENTIFIANT',
};

const REDACT_TOKEN = '[EXPURGE]';

// ─── Helpers ─────────────────────────────────────────────────

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function detectPropertyCategory(
  key: string,
  value: string,
): PseudoCategory | null {
  const v = String(value).trim();
  if (!v) return null;

  const tokens = key.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (tokens.some((tok) => COMPANY_ID_KEY_RE.test(tok))) return 'identifiant';

  // Pattern-based detection (value)
  if (EMAIL_RE.test(v)) return 'email';
  if (PHONE_RE.test(v) && !DATE_LIKE_RE.test(v)) return 'telephone';
  if (IBAN_RE.test(v)) return 'iban';

  // Name-based detection (key) — multilingual fragment matching.
  // A fragment must match at the START of a key token ("tel" matches
  // "telephone pro" but not "hotel").
  for (const tok of tokens) {
    const exact = EXACT_KEY_TOKENS[tok];
    if (exact) return exact;
  }
  for (const [fragment, category] of Object.entries(KEY_FRAGMENTS)) {
    if (tokens.some((tok) => tok.startsWith(fragment))) return category;
  }

  return null;
}

function elementCategory(tags: string[]): PseudoCategory {
  for (const tag of tags) {
    const cat = TAG_TO_CATEGORY[tag.toLowerCase()];
    if (cat) return cat;
  }
  return 'element';
}

function pad(n: number): string {
  return n.toString().padStart(2, '0');
}

// ─── Build sanitize map ─────────────────────────────────────

export function buildSanitizeMap(
  context: GraphContext,
  mode: SanitizationMode,
): SanitizeMap {
  const forward = new Map<string, string>();
  const reverse = new Map<string, string>();
  const counters = new Map<PseudoCategory, number>();

  function nextPseudo(category: PseudoCategory): string {
    if (mode === 'redact') return REDACT_TOKEN;
    const count = (counters.get(category) ?? 0) + 1;
    counters.set(category, count);
    return `${CATEGORY_PREFIX[category]}_${pad(count)}`;
  }

  function addMapping(real: string, category: PseudoCategory): void {
    if (!real || forward.has(real)) return;
    const pseudo = nextPseudo(category);
    forward.set(real, pseudo);
    // In redact mode multiple values map to same token — reverse is not usable
    if (mode === 'pseudonymize') {
      reverse.set(pseudo, real);
    }
  }

  // 0. Dossier name
  if (context.dossier.name) {
    addMapping(context.dossier.name, 'enquete');
  }

  // 1. Element labels
  for (const el of context.elements) {
    addMapping(el.label, elementCategory(el.tags));
  }

  // 2. PII properties
  for (const el of context.elements) {
    for (const [key, value] of Object.entries(el.properties)) {
      if (value == null) continue;
      const v = String(value);
      const cat = detectPropertyCategory(key, v);
      if (cat) addMapping(v, cat);
    }
  }

  // 3. Link PII properties
  for (const link of context.links) {
    for (const [key, value] of Object.entries(link.properties)) {
      if (value == null) continue;
      const v = String(value);
      const cat = detectPropertyCategory(key, v);
      if (cat) addMapping(v, cat);
    }
  }

  // 4. Comment authors
  if (context.comments) {
    for (const c of context.comments) {
      if (c.author && !forward.has(c.author)) {
        addMapping(c.author, 'analyste');
      }
    }
  }

  // 5. Short-form aliases for multi-word org/lieu/enquete labels.
  //    Strip known generic prefixes/suffixes to derive the distinctive core name,
  //    then map that short form to the same pseudo as the full label.
  //    e.g. "Nexalta Group" → strip "Group" → add "Nexalta" → ORGANISATION_01
  //    e.g. "Banque Nationale de Genève" → strip "Banque", "Nationale", "de" → "Genève" too short alone, skip
  //    Only for orgs/lieux (not persons — too many "Jean", "Marie" collisions).
  const SHORT_FORM_CATEGORIES: Set<PseudoCategory> = new Set([
    'organisation', 'lieu', 'enquete',
  ]);
  const GENERIC_TOKENS = new Set([
    // ── Business terms (multi-language) ──────────────────────
    // FR
    'groupe', 'entreprise', 'association', 'fondation', 'institut', 'société', 'societe',
    'banque', 'caisse', 'mutuelle', 'coopérative', 'cooperative',
    // EN
    'group', 'company', 'corporation', 'corp', 'foundation', 'institute', 'consulting',
    'services', 'holdings', 'holding', 'limited', 'bank', 'trust', 'partners',
    // DE
    'gruppe', 'gesellschaft', 'unternehmen', 'verein', 'stiftung', 'werk', 'werke',
    'beratung', 'dienstleistungen', 'beteiligungen',
    // ES
    'grupo', 'empresa', 'corporación', 'corporacion', 'asociación', 'asociacion',
    'fundación', 'fundacion', 'banco', 'servicios', 'consultoria',
    // IT
    'gruppo', 'azienda', 'impresa', 'associazione', 'fondazione', 'istituto',
    'banca', 'servizi', 'consulenza',
    // PT
    'empresa', 'corporação', 'corporacao', 'associação', 'associacao',
    'fundação', 'fundacao', 'banco', 'serviços', 'servicos',
    // PL
    'grupa', 'firma', 'spółka', 'spolka', 'stowarzyszenie', 'fundacja', 'instytut',
    // NL
    'groep', 'bedrijf', 'onderneming', 'vereniging', 'stichting', 'diensten',
    // CA/EU — mostly overlap with ES/FR
    // UA
    'група', 'компанія', 'корпорація', 'банк', 'фонд', 'послуги',
    // ── Legal suffixes (universal) ───────────────────────────
    'sarl', 'sasu', 'eurl', 'gmbh', 'llc', 'ltd', 'inc', 'sas', 'sa', 'ag', 'bv', 'nv',
    'plc', 'pty', 'srl', 'spa', 'kft', 'ooo', 'oao', 'zao',
    // ── Geographic generics (multi-language) ─────────────────
    'nord', 'north', 'south', 'east', 'west', 'sud', 'est', 'ouest',
    'saint', 'sainte', 'san', 'santa', 'são', 'sao', 'sint',
    'ville', 'city', 'stadt', 'ciudad', 'città', 'citta', 'cidade', 'miasto',
    'port', 'porto', 'hafen', 'puerto',
    'mont', 'mount', 'berg', 'monte',
    'place', 'platz', 'plaza', 'piazza', 'praça', 'praca', 'plein',
    'centre', 'center', 'zentrum', 'centro', 'centrum',
    'region', 'région', 'distrito', 'bezirk', 'oblast',
    'national', 'nationale', 'internacional', 'international', 'internazionale',
    'general', 'général', 'générale', 'generale',
    // ── Stopwords (multi-language) ───────────────────────────
    // FR
    'de', 'du', 'des', 'la', 'le', 'les', 'et', 'en', 'au', 'aux',
    // EN
    'the', 'of', 'and', 'for',
    // DE
    'der', 'die', 'das', 'und', 'für', 'fur', 'von', 'vom',
    // ES
    'el', 'los', 'las', 'del', 'por', 'para',
    // IT
    'il', 'lo', 'gli', 'della', 'dello', 'dei', 'degli', 'delle', 'per',
    // PT
    'do', 'dos', 'das', 'pela', 'pelo',
    // NL
    'het', 'een', 'van',
    // PL
    'dla', 'przy',
  ]);
  const shortFormTargets: { label: string; cat: PseudoCategory }[] = context.elements.map(
    (el) => ({ label: el.label, cat: elementCategory(el.tags) }),
  );
  if (context.dossier.name) {
    shortFormTargets.push({ label: context.dossier.name, cat: 'enquete' });
  }
  for (const { label, cat } of shortFormTargets) {
    if (!SHORT_FORM_CATEGORIES.has(cat)) continue;
    const pseudo = forward.get(label);
    if (!pseudo) continue;
    const words = label.split(/[\s\-_.,;:'"()]+/).filter(Boolean);
    if (words.length < 2) continue;
    // Derive short form = label minus all generic tokens
    const distinctive = words.filter((w) => !GENERIC_TOKENS.has(w.toLowerCase()) && w.length > 2);
    if (distinctive.length === 0 || distinctive.length === words.length) continue;
    const shortForm = distinctive.join(' ');
    // Only add if the short form is meaningfully different from the full label
    // and long enough to avoid false positives (>4 chars)
    if (shortForm.length > 4 && !forward.has(shortForm)) {
      forward.set(shortForm, pseudo);
      if (mode === 'pseudonymize') {
        reverse.set(pseudo, label);
      }
    }
  }

  // 5b. Per-token aliases for person and analyst names.
  //     "Marc Lemaire" in the graph, but notes say "Lemaire", "M. Lemaire"
  //     or "MARC" — each distinctive token of a person label maps to the
  //     same pseudo as the full name. Safe now that the text replacer
  //     enforces word boundaries (a bare "Marc" no longer corrupts
  //     "Marché"). Ambiguous tokens (shared by several persons) keep the
  //     first mapping: attribution may be off but the name never leaks.
  const personTargets: string[] = context.elements
    .filter((el) => elementCategory(el.tags) === 'personne')
    .map((el) => el.label);
  if (context.comments) {
    for (const c of context.comments) if (c.author) personTargets.push(c.author);
  }
  for (const label of personTargets) {
    const pseudo = forward.get(label);
    if (!pseudo) continue;
    const words = label.split(/[\s\-_.,;:'"()]+/).filter(Boolean);
    if (words.length < 2) continue; // single-word labels already mapped in full
    for (const w of words) {
      if (w.length < 3) continue; // initials, particles
      if (GENERIC_TOKENS.has(w.toLowerCase())) continue;
      if (!forward.has(w)) {
        forward.set(w, pseudo);
        // reverse already resolves this pseudo to the full label
      }
    }
  }

  // 6. Free-text PII scan — detect emails, phones, IBANs embedded in
  //    notes, descriptions, event labels AND property values (a property
  //    like `info: "joignable au 06 12 34 56 78"` fails the anchored
  //    whole-value detection but must not leak).
  const freeTexts: string[] = [];
  if (context.dossier.description) freeTexts.push(context.dossier.description);
  for (const el of context.elements) {
    if (el.notes) freeTexts.push(el.notes);
    for (const t of el.extractedTexts) if (t) freeTexts.push(t);
    for (const ev of el.events) {
      if (ev.label) freeTexts.push(ev.label);
      if (ev.description) freeTexts.push(ev.description);
    }
    for (const v of Object.values(el.properties)) {
      if (typeof v === 'string' && v) freeTexts.push(v);
    }
  }
  for (const link of context.links) {
    if (link.notes) freeTexts.push(link.notes);
    if (link.label) freeTexts.push(link.label);
    for (const v of Object.values(link.properties)) {
      if (typeof v === 'string' && v) freeTexts.push(v);
    }
  }
  if (context.comments) {
    for (const c of context.comments) {
      if (c.content) freeTexts.push(c.content);
    }
  }
  for (const text of freeTexts) {
    for (const m of text.matchAll(EMAIL_INLINE_RE)) {
      addMapping(m[0], 'email');
    }
    for (const m of text.matchAll(IBAN_INLINE_RE)) {
      addMapping(m[0], 'iban');
    }
    // Phone: only match sequences with at least one digit group separator to reduce false positives
    for (const m of text.matchAll(PHONE_INLINE_RE)) {
      const candidate = m[0].trim();
      // Skip short matches or pure digit runs that might be years/IDs
      if (candidate.length < 8) continue;
      if (/^\d{4}$/.test(candidate)) continue; // skip year-like patterns
      if (DATE_LIKE_RE.test(candidate)) continue;
      addMapping(candidate, 'telephone');
    }
  }

  return { forward, reverse, mode };
}

// ─── Extend a map with document-local PII ────────────────────
//
// buildSanitizeMap only knows PII already present in the graph. Text
// extracted from a document that hasn't been added to the graph yet
// (e.g. a freshly-dropped PDF, ahead of NER) can contain names, emails,
// phones or IBANs the graph has never seen. This scans that raw text
// directly (inline patterns) and — when given local NER spans (GLiNER) —
// adds detected person/org/place names too, so nothing new leaks before
// the graph even knows about it.

/** GLiNER label -> sanitization category. Labels not listed fall back to
 *  'element' (still redacted, generically typed) unless explicitly excluded
 *  below as non-identifying. Covers labels used across all document types
 *  in glinerService.ts's LABELS_BY_DOC_TYPE. */
const GLINER_LABEL_TO_CATEGORY: Record<string, PseudoCategory> = {
  personne: 'personne', expert: 'personne', actionnaire: 'personne',
  entreprise: 'organisation', organisation: 'organisation',
  'société écran': 'organisation', trust: 'organisation',
  assureur: 'organisation', juridiction: 'organisation',
  lieu: 'lieu', pays: 'lieu',
  adresse: 'adresse',
  'numéro de téléphone': 'telephone',
  email: 'email',
  iban: 'iban',
  'compte bancaire': 'compte',
  'véhicule': 'vehicule', immatriculation: 'vehicule',
  document: 'document', 'numéro de police': 'document',
};

/** Labels that describe facts, not identifying entities — never pseudonymized. */
const GLINER_LABEL_EXCLUDE = new Set([
  'date', 'montant', 'devise', 'heure', 'infraction', 'forme juridique',
  'capital', 'vulnérabilité', 'cve', 'hash', 'malware', 'domaine', 'serveur',
  'siren', 'adresse ip',
]);

/** Highest existing pseudonym index for a category, so extensions continue the same numbering. */
function currentMaxIndex(map: SanitizeMap, category: PseudoCategory): number {
  const prefix = `${CATEGORY_PREFIX[category]}_`;
  let max = 0;
  for (const pseudo of map.forward.values()) {
    if (!pseudo.startsWith(prefix)) continue;
    const n = parseInt(pseudo.slice(prefix.length), 10);
    if (!isNaN(n) && n > max) max = n;
  }
  return max;
}

/**
 * Mutates `map` in place, adding entries for PII found directly in `text`
 * (email/phone/IBAN patterns) and in `spans` (local NER candidates — pass
 * `[]` when no local model is available). Respects `map.mode`: redact mode
 * maps everything to the shared token with no reverse entry, same as
 * buildSanitizeMap. Safe to call even after the map has already been used
 * by sanitizeText/desanitizeText — invalidates their compiled-replacer
 * cache so later calls pick up the new entries instead of a stale regex.
 */
export function extendSanitizeMapWithText(
  map: SanitizeMap,
  text: string,
  spans: { text: string; label: string }[] = [],
): void {
  const counters = new Map<PseudoCategory, number>();
  let changed = false;
  function add(real: string, category: PseudoCategory): void {
    const value = real.trim();
    if (!value || map.forward.has(value)) return;
    let pseudo: string;
    if (map.mode === 'redact') {
      pseudo = REDACT_TOKEN;
    } else {
      const count = (counters.get(category) ?? currentMaxIndex(map, category)) + 1;
      counters.set(category, count);
      pseudo = `${CATEGORY_PREFIX[category]}_${pad(count)}`;
    }
    map.forward.set(value, pseudo);
    if (map.mode === 'pseudonymize') map.reverse.set(pseudo, value);
    changed = true;
  }

  for (const m of text.matchAll(EMAIL_INLINE_RE)) add(m[0], 'email');
  for (const m of text.matchAll(IBAN_INLINE_RE)) add(m[0], 'iban');
  for (const m of text.matchAll(PHONE_INLINE_RE)) {
    const candidate = m[0].trim();
    if (candidate.length < 8) continue;
    if (/^\d{4}$/.test(candidate)) continue; // skip year-like patterns
    if (DATE_LIKE_RE.test(candidate)) continue;
    add(candidate, 'telephone');
  }

  for (const span of spans) {
    const label = span.label.toLowerCase();
    if (GLINER_LABEL_EXCLUDE.has(label)) continue;
    add(span.text, GLINER_LABEL_TO_CATEGORY[label] ?? 'element');
  }

  if (changed) {
    _forwardCache.delete(map);
    _reverseCache.delete(map);
  }
}

// ─── Compiled regex for text replacement ─────────────────────

/** Fold to lowercase without diacritics — "Genève" and "Geneve" compare equal. */
function fold(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

interface CompiledReplacer {
  regex: RegExp;
  lookup: Map<string, string>;
}

/**
 * Compile keys into a single alternation regex with word-boundary guards
 * (Unicode lookarounds — a mapped "Marc" must not fire inside "Marché")
 * and diacritic tolerance (each key also matches its unaccented form).
 * Lookup is by folded match.
 */
function compileReplacer(entries: Map<string, string>): CompiledReplacer | null {
  if (entries.size === 0) return null;
  const lookup = new Map<string, string>();
  const variants = new Set<string>();
  for (const [key, value] of entries) {
    const folded = fold(key);
    if (!lookup.has(folded)) lookup.set(folded, value);
    variants.add(key);
    variants.add(folded);
  }
  // Sort by length descending to avoid partial matches
  const sorted = [...variants].sort((a, b) => b.length - a.length);
  const pattern = sorted.map(escapeRegExp).join('|');
  const regex = new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${pattern})(?![\\p{L}\\p{N}])`,
    'giu',
  );
  return { regex, lookup };
}

// Compiled replacers are cached per map object — sanitizeText is called
// once per field on the whole graph, recompiling would be quadratic.
const _forwardCache = new WeakMap<SanitizeMap, CompiledReplacer | null>();
const _reverseCache = new WeakMap<SanitizeMap, CompiledReplacer | null>();

function getReplacer(
  map: SanitizeMap,
  direction: 'forward' | 'reverse',
): CompiledReplacer | null {
  const cache = direction === 'forward' ? _forwardCache : _reverseCache;
  if (!cache.has(map)) {
    cache.set(map, compileReplacer(direction === 'forward' ? map.forward : map.reverse));
  }
  return cache.get(map) ?? null;
}

// ─── Text sanitization / desanitization ─────────────────────

export function sanitizeText(text: string, map: SanitizeMap): string {
  if (!text || map.forward.size === 0) return text;
  const replacer = getReplacer(map, 'forward');
  if (!replacer) return text;
  return text.replace(replacer.regex, (match) => replacer.lookup.get(fold(match)) ?? match);
}

export function desanitizeText(text: string, map: SanitizeMap): string {
  if (!text || map.reverse.size === 0) return text;
  const replacer = getReplacer(map, 'reverse');
  if (!replacer) return text;
  // A model may drop or add the zeros of a token ("ELEMENT_2" for ELEMENT_02):
  // brought back to the token's own numbering when that one exists
  const tokens = text.replace(/\b([A-Z]{2,})_(\d+)\b/g, (m, prefix: string, n: string) => {
    if (map.reverse.has(m)) return m;
    const padded = `${prefix}_${pad(Number(n))}`;
    return map.reverse.has(padded) ? padded : m;
  });
  return tokens.replace(replacer.regex, (match) => replacer.lookup.get(fold(match)) ?? match);
}

// ─── Deep-clone and sanitize GraphContext ────────────────────

export function sanitizeGraphContext(
  context: GraphContext,
  map: SanitizeMap,
): GraphContext {
  if (map.forward.size === 0) return context;

  const s = (text: string) => sanitizeText(text, map);
  const lookup = (label: string) => map.forward.get(label) ?? s(label);

  // Dossier
  const dossier = {
    ...context.dossier,
    name: s(context.dossier.name),
    description: s(context.dossier.description),
    tags: context.dossier.tags.map(s),
  };

  // Elements
  const elements: SerializedElement[] = context.elements.map((el) => {
    const properties: Record<string, string | number | boolean | null> = {};
    for (const [k, v] of Object.entries(el.properties)) {
      if (v == null) { properties[k] = v; continue; }
      properties[k] = typeof v === 'string' ? s(v) : v;
    }

    return {
      ...el,
      label: lookup(el.label),
      source: s(el.source),
      tags: el.tags.map(s),
      notes: s(el.notes),
      extractedTexts: el.extractedTexts.map(s),
      properties,
      events: el.events.map((ev) => ({
        ...ev,
        label: s(ev.label),
        description: s(ev.description),
        ...(ev.source && { source: s(ev.source) }),
      })),
    };
  });

  // Links
  const links: SerializedLink[] = context.links.map((link) => {
    const properties: Record<string, string | number | boolean | null> = {};
    for (const [k, v] of Object.entries(link.properties)) {
      if (v == null) { properties[k] = v; continue; }
      properties[k] = typeof v === 'string' ? s(v) : v;
    }

    return {
      ...link,
      from: lookup(link.from),
      to: lookup(link.to),
      label: s(link.label),
      source: s(link.source),
      tags: link.tags.map(s),
      notes: s(link.notes),
      properties,
    };
  });

  // Comments
  let comments: SerializedComment[] | undefined;
  if (context.comments) {
    comments = context.comments.map((c) => ({
      ...c,
      author: lookup(c.author),
      content: s(c.content),
      target: lookup(c.target),
    }));
  }

  // Metrics
  let metrics: GraphMetrics | undefined;
  if (context.metrics) {
    metrics = { ...context.metrics };
    if (metrics.centralNodes) {
      metrics.centralNodes = metrics.centralNodes.map((n) => ({
        ...n,
        label: lookup(n.label),
      }));
    }
    if (metrics.bridges) {
      metrics.bridges = metrics.bridges.map(lookup);
    }
    if (metrics.isolated) {
      metrics.isolated = metrics.isolated.map(lookup);
    }
    if (metrics.clusters) {
      metrics.clusters = metrics.clusters.map((c) => ({
        ...c,
        memberLabels: c.memberLabels.map(lookup),
      }));
    }
  }

  // Timeline
  let timeline: TimelineEntry[] | undefined;
  if (context.timeline) {
    timeline = context.timeline.map((entry) => ({
      ...entry,
      label: s(entry.label),
      description: s(entry.description),
    }));
  }

  return {
    dossier,
    elements,
    links,
    ...(comments && { comments }),
    ...(metrics && { metrics }),
    ...(timeline && { timeline }),
    ...(context.queryFocus && { queryFocus: context.queryFocus.map(lookup) }),
    ...(context._matchedLabels && { _matchedLabels: context._matchedLabels.map(lookup) }),
    tokenEstimate: context.tokenEstimate,
  };
}

// ─── Prompt note ─────────────────────────────────────────────

/**
 * Append the pseudonym note to a system prompt when its data was sanitized:
 * otherwise models report CATEGORIE_NN tokens as missing or unresolved values.
 */
export function withPseudonymNote(systemPrompt: string, map: SanitizeMap | null): string {
  return map ? `${systemPrompt}\n\n${loadPrompt('pseudonyms')}` : systemPrompt;
}
