/**
 * Resolve an extracted entity type (e.g. "personne", "vehicule", "compte")
 * to the canonical tag name already known by ZN — a TagSet from the Tag Manager
 * ("Personne", "Véhicule", "Compte bancaire") or a tag already used in the dossier.
 *
 * Without this, extraction creates near-duplicate tags ("personne" vs "Personne")
 * that don't inherit the TagSet's icon / shape / color.
 *
 * Resolution order: analyst mapping (OneNeurone settings) → exact match
 * (case/accent-insensitive) → built-in aliases → type unchanged.
 */

import { getHostAPI } from '../hostAPI.ts';
import { useNeuroneStore } from '../stores/neuroneStore.ts';

/** Entity types emitted by the NER prompts (prompts/ner*.md). */
export const NER_ENTITY_TYPES = [
  'personne', 'entreprise', 'lieu', 'compte', 'vehicule', 'telephone', 'email',
  'document', 'evenement', 'infraction', 'mesure_judiciaire', 'ioc', 'malware',
  'vulnerabilite', 'campagne',
];

/** NER types whose wording differs from the default ZN TagSets. */
const TYPE_ALIASES: Record<string, string[]> = {
  compte: ['compte bancaire'],
  organisation: ['entreprise'],
  societe: ['entreprise'],
  wallet: ['wallet crypto'],
};

export function normalizeTag(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Tag names known by ZN: Tag Manager TagSets first, then tags used in the open dossier. */
export function knownTagNames(): string[] {
  const { stores } = getHostAPI();
  const names: string[] = [];
  const tagSets = stores.useTagSetStore?.getState().tagSets;
  if (tagSets) {
    for (const ts of tagSets.values()) names.push(ts.name);
  }
  for (const el of stores.useDossierStore.getState().elements ?? []) {
    for (const tag of el.tags ?? []) names.push(tag);
  }
  return names;
}

function buildIndex(): Map<string, string> {
  const byNorm = new Map<string, string>();
  for (const name of knownTagNames()) {
    const key = normalizeTag(name);
    // First seen wins: TagSets are listed before dossier tags
    if (key && !byNorm.has(key)) byNorm.set(key, name);
  }
  return byNorm;
}

/** Automatic resolution only (ignores analyst mappings). */
export function autoResolveTypeTag(type: string): string {
  const normalized = normalizeTag(type);
  if (!normalized) return type;
  const byNorm = buildIndex();

  const direct = byNorm.get(normalized);
  if (direct) return direct;

  for (const alias of TYPE_ALIASES[normalized] ?? []) {
    const match = byNorm.get(alias);
    if (match) return match;
  }

  return type;
}

function findMapping(type: string): string | undefined {
  const mappings = useNeuroneStore.getState().typeTagMappings;
  const normalized = normalizeTag(type);
  for (const [term, tag] of Object.entries(mappings)) {
    if (tag.trim() && normalizeTag(term) === normalized) return tag.trim();
  }
  return undefined;
}

export function resolveTypeTag(type: string): string {
  const mapped = findMapping(type);
  if (mapped) {
    // Align casing/accents with an existing tag when the analyst typed it loosely
    return buildIndex().get(normalizeTag(mapped)) ?? mapped;
  }
  return autoResolveTypeTag(type);
}
