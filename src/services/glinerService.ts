// ─── GLiNER Service ─────────────────────────────────────────
//
// Maps document types to entity labels, runs GLiNER pre-extraction,
// and formats results as hints for the LLM NER prompt.

import { glinerAdapter } from './glinerAdapter.ts';
import type { GLiNERSpan, GLiNERConfig } from '../types/neurone.ts';

// ─── Default config ──────────────────────────────────────────

export const GLINER_DEFAULTS: GLiNERConfig = {
  enabled: false,
  modelPath: 'https://huggingface.co/onnx-community/gliner_small-v2.1/resolve/main/onnx/model.onnx',
  tokenizerPath: 'onnx-community/gliner_small-v2.1',
  wasmPaths: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.19.2/dist/',
  threshold: 0.5,
};

// ─── Entity labels per document type ────────────────────────

const LABELS_BY_DOC_TYPE: Record<string, string[]> = {
  pv_judiciaire: [
    'personne', 'entreprise', 'lieu', 'document',
    'infraction', 'juridiction', 'date', 'véhicule',
    'numéro de téléphone', 'adresse',
  ],
  rapport_soc: [
    'personne', 'entreprise', 'adresse IP', 'hash',
    'CVE', 'malware', 'domaine', 'email',
    'serveur', 'vulnérabilité',
  ],
  article_presse: [
    'personne', 'entreprise', 'lieu', 'organisation',
    'montant', 'date', 'pays',
  ],
  rapport_enquete: [
    'personne', 'entreprise', 'compte bancaire', 'IBAN',
    'montant', 'devise', 'société écran', 'trust',
    'pays', 'date', 'SIREN',
  ],
  document_corporate: [
    'personne', 'entreprise', 'SIREN', 'capital',
    'actionnaire', 'date', 'adresse', 'pays',
    'forme juridique',
  ],
  enquete_sinistre: [
    'personne', 'entreprise', 'véhicule', 'lieu',
    'montant', 'date', 'numéro de police',
    'expert', 'assureur',
  ],
  enquete_privee: [
    'personne', 'entreprise', 'véhicule', 'lieu',
    'adresse', 'numéro de téléphone', 'date',
    'immatriculation', 'heure',
  ],
  autre: [
    'personne', 'entreprise', 'lieu', 'date',
    'montant', 'document', 'organisation',
  ],
  // Used for the pre-extraction sanitization pass — the document type isn't
  // known yet at that point (classification hasn't run), and unlike the
  // per-type lists above this one must stay privacy-complete regardless of
  // what the document turns out to be, so it's a superset of every
  // identity-adjacent label used across all document types.
  sanitization: [
    'personne', 'entreprise', 'organisation', 'lieu', 'adresse', 'pays',
    'numéro de téléphone', 'email', 'IBAN', 'compte bancaire',
    'véhicule', 'immatriculation', 'document', 'société écran', 'trust',
  ],
};

// ─── Pre-extraction ──────────────────────────────────────────

/**
 * Run GLiNER NER on text, using labels appropriate for the document type.
 * Returns spans with timing info. Non-blocking — caller handles errors.
 */
export async function glinerPreExtract(
  text: string,
  documentType: string,
  config?: Partial<GLiNERConfig>,
): Promise<{ spans: GLiNERSpan[]; timingMs: number }> {
  const threshold = config?.threshold ?? GLINER_DEFAULTS.threshold;
  const labels = LABELS_BY_DOC_TYPE[documentType] ?? LABELS_BY_DOC_TYPE.autre;

  // GLiNER has a max input length — chunk if needed (rough: ~512 tokens ≈ 2000 chars)
  const MAX_CHARS = 2000;
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += MAX_CHARS) {
    chunks.push(text.slice(i, i + MAX_CHARS));
  }

  const start = performance.now();
  const spans = await glinerAdapter.extract(chunks, labels, threshold);
  const timingMs = Math.round(performance.now() - start);

  // Deduplicate spans by text+label (same entity found in multiple chunks)
  const seen = new Set<string>();
  const unique = spans.filter((s) => {
    const key = `${s.text.toLowerCase()}|${s.label}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return { spans: unique, timingMs };
}

// ─── Hints formatting for LLM prompt ────────────────────────

/**
 * Format GLiNER spans as a hint block to prepend to the LLM NER prompt.
 * The LLM uses these as candidates to refine, not as final results.
 */
// Labels that GLiNER detects but should become properties, not entities
const PROPERTY_LABELS = new Set([
  'lieu', 'adresse', 'pays', 'date', 'montant', 'devise',
  'heure', 'numéro de téléphone', 'adresse IP',
]);

export function formatGLiNERHints(spans: GLiNERSpan[]): string {
  if (spans.length === 0) return '';

  // Separate entity candidates from property candidates
  const entitySpans: GLiNERSpan[] = [];
  const propertySpans: GLiNERSpan[] = [];
  for (const s of spans) {
    if (PROPERTY_LABELS.has(s.label)) {
      propertySpans.push(s);
    } else {
      entitySpans.push(s);
    }
  }

  // Sort by score desc, take top 30 entities + top 20 properties
  const topEntities = [...entitySpans].sort((a, b) => b.score - a.score).slice(0, 30);
  const topProperties = [...propertySpans].sort((a, b) => b.score - a.score).slice(0, 20);

  const lines: string[] = [];

  if (topEntities.length > 0) {
    lines.push('Entites candidates (a confirmer ou rejeter) :');
    for (const s of topEntities) {
      lines.push(`- "${s.text}" → ${s.label} (score: ${s.score.toFixed(2)})`);
    }
  }

  if (topProperties.length > 0) {
    lines.push('');
    lines.push('Valeurs detectees (a utiliser comme PROPRIETES des entites, PAS comme entites) :');
    for (const s of topProperties) {
      lines.push(`- "${s.text}" → ${s.label} (score: ${s.score.toFixed(2)})`);
    }
  }

  return [
    '## Pre-detection NER local (indices uniquement)',
    '',
    'Un modele NER local a detecte les elements suivants.',
    'ATTENTION : ce sont des INDICES, pas des resultats definitifs.',
    '- Verifie chaque candidat contre le texte source',
    '- Les lieux, adresses, dates et montants sont souvent des PROPRIETES, pas des entites',
    '- Tu peux rejeter des candidats ou en ajouter que le modele aurait manques',
    '- Applique strictement les regles du prompt (types d\'entites, proprietes, etc.)',
    '',
    ...lines,
  ].join('\n');
}

// ─── Lifecycle helpers ──────────────────────────────────────

export async function initGLiNER(config?: Partial<GLiNERConfig>): Promise<void> {
  const modelPath = config?.modelPath ?? GLINER_DEFAULTS.modelPath;
  const tokenizerPath = config?.tokenizerPath ?? GLINER_DEFAULTS.tokenizerPath;
  const wasmPaths = config?.wasmPaths ?? GLINER_DEFAULTS.wasmPaths;
  await glinerAdapter.ensureLoaded(modelPath, tokenizerPath, wasmPaths);
}

export function terminateGLiNER(): void {
  glinerAdapter.terminate();
}

export function isGLiNERReady(): boolean {
  return glinerAdapter.isReady();
}
