import { useState, useRef, useMemo, useCallback, useEffect } from 'react';
import { useTranslation } from '../hooks/useTranslation.ts';
import { Loader2, Trash2, ChevronDown, Scan, Calendar, ArrowLeft, RefreshCw, Upload, FileWarning, AlertCircle } from 'lucide-react';
import { useNeuroneStore } from '../stores/neuroneStore.ts';
import { getHostAPI } from '../hostAPI.ts';
import { resolveTypeTag } from '../utils/tagResolver.ts';
import { hashFile } from '../utils/sourceAnchors.ts';
import { getDocumentRefs, saveDocumentRef } from '../db/neuroneDb.ts';
import { ExtractionRow } from './ExtractionRow.tsx';
import { MergeDialog } from './MergeDialog.tsx';
import { ContextPreview } from './ContextPreview.tsx';
import {
  aggregateTexts,
  aggregateSourceText,
  extractEntities,
  prepareExtractionSanitizeMap,
  detectDuplicates,
  acceptEntity,
  acceptRelationship,
  acceptEvents,
  mergeIntoElement,
  sourcePartsFor,
  reExtractAssetText,
  readFileText,
  renderFileToImages,
  ocrWithVision,
  ocrAssetWithVision,
} from '../services/extractionService.ts';
import type { MergeSelection, AcceptEntitySourceOptions, ExtractionSanitizePrep } from '../services/extractionService.ts';
import type { PassageContext } from '../services/passageService.ts';
import { useLakeScope, readLakeGraph, lakeExtractionSource, EXTRACTION_LAKE_ROWS } from '../services/lakeScope.ts';
import type { LakeScope } from '../services/graphTools/lakeTools.ts';
import { isRemoteEndpoint } from '../services/endpointLocality.ts';
import { isAbortError, errorMessage } from '../services/providerError.ts';
import { buildGraphContext } from '../services/contextBuilderService.ts';
import type { MatchCandidate } from './MergeDialog.tsx';
import type { ExtractedEntity, ExtractionSource } from '../types/neurone.ts';
import { formatLocalDate, formatPropertyValue } from '../utils/dateFormat.ts';

// ─── Source file accordion ─────────────────────────────────

function SourceAccordion({ label, content, reference, onReferenceChange }: {
  label: string;
  content: string;
  /** Analyst-given reference; the field is shown only when `onReferenceChange` is given. */
  reference?: string;
  onReferenceChange?: (reference: string) => void;
}) {
  const { t } = useTranslation('neurone');
  const [open, setOpen] = useState(false);
  const chars = content.length;
  const lines = content.split('\n').length;
  return (
    <div className="mb-1 border border-border-default rounded">
      <button
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1 w-full px-2 py-1 text-xs text-left hover:bg-bg-secondary"
      >
        <ChevronDown className={`w-3 h-3 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
        <span className="font-medium text-text-secondary truncate flex-1">{label}</span>
        <span className="text-text-tertiary shrink-0">{lines}l · {chars > 1000 ? `${(chars / 1000).toFixed(1)}k` : chars} chars</span>
      </button>
      {onReferenceChange && (
        <div className="px-2 pb-1.5">
          <input
            // Remount when the stored value arrives or changes
            key={reference ?? ''}
            type="text"
            defaultValue={reference ?? ''}
            maxLength={120}
            placeholder={t('document_reference_placeholder')}
            title={t('document_reference_hint')}
            onBlur={(e) => {
              if (e.target.value.trim() !== (reference ?? '')) onReferenceChange(e.target.value);
            }}
            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
            className="w-full px-2 py-1 text-xs rounded border border-border-default bg-bg-primary text-text-primary focus:outline-none focus:border-accent"
          />
        </div>
      )}
      {open && (
        <div className="px-2 pb-2 max-h-48 overflow-y-auto">
          <pre className="text-[11px] text-text-tertiary whitespace-pre-wrap break-words leading-relaxed">{content.slice(0, 3000)}{content.length > 3000 ? '\n…' : ''}</pre>
        </div>
      )}
    </div>
  );
}

interface ExtractionPanelProps {
  dossierId: string;
}

export function ExtractionPanel({ dossierId }: ExtractionPanelProps) {
  const { t } = useTranslation('neurone');
  const { useDossierStore, useSelectionStore } = getHostAPI().stores;
  const synapseConfig = useNeuroneStore((s) => s.synapseConfig);
  const extractionSource = useNeuroneStore((s) => s.extractionSource);
  const setExtractionSource = useNeuroneStore((s) => s.setExtractionSource);
  const extractionResults = useNeuroneStore((s) => s.extractionResults);
  const extractionRelationships = useNeuroneStore((s) => s.extractionRelationships);
  const extractionEvents = useNeuroneStore((s) => s.extractionEvents);
  const extractionDocumentType = useNeuroneStore((s) => s.extractionDocumentType);
  const extractionLoading = useNeuroneStore((s) => s.extractionLoading);
  const extractionPhase = useNeuroneStore((s) => s.extractionPhase);
  const setExtractionResults = useNeuroneStore((s) => s.setExtractionResults);
  const updateEntityStatus = useNeuroneStore((s) => s.updateEntityStatus);
  const setExtractionLoading = useNeuroneStore((s) => s.setExtractionLoading);
  const setExtractionPhase = useNeuroneStore((s) => s.setExtractionPhase);
  const clearExtraction = useNeuroneStore((s) => s.clearExtraction);
  const extractionCreateLink = useNeuroneStore((s) => s.extractionCreateLink);
  const setExtractionCreateLink = useNeuroneStore((s) => s.setExtractionCreateLink);
  const extractionLabelSource = useNeuroneStore((s) => s.extractionLabelSource);
  const setExtractionLabelSource = useNeuroneStore((s) => s.setExtractionLabelSource);
  const elements = useDossierStore((s: any) => s.elements);
  const selectedElementIds = useSelectionStore((s: any) => s.selectedElementIds);

  // Counter to force re-aggregation after PDF text re-extraction
  const [aggregateVersion, setAggregateVersion] = useState(0);

  // In the DataLake shown: its rows picked or put forward (contract 8) instead of the graph's selection
  const lakeScope = useLakeScope(dossierId, EXTRACTION_LAKE_ROWS);
  const [lakePreview, setLakePreview] = useState<{ scope: LakeScope; lakeName: string; source: ExtractionSource } | null>(null);
  useEffect(() => {
    if (!lakeScope || extractionSource || lakeScope.ids.length === 0) {
      setLakePreview(null);
      return;
    }
    let alive = true;
    readLakeGraph(dossierId, lakeScope, false).then(
      (g) => { if (alive) setLakePreview({ scope: lakeScope, lakeName: g.lakeName, source: lakeExtractionSource(g) }); },
      (err: unknown) => {
        console.warn('[OneNeurone] DataLake rows', err);
        if (alive) setLakePreview(null);
      },
    );
    return () => { alive = false; };
  }, [lakeScope, extractionSource, dossierId]);

  // Live selection info (when no extraction source is set yet)
  const graphPreview = useMemo(() => {
    if (extractionSource || lakeScope) return null;
    const ids = Array.from(selectedElementIds) as string[];
    if (ids.length === 0) return null;
    return aggregateTexts(ids);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedElementIds, extractionSource, aggregateVersion, lakeScope]);
  const selectionPreview = lakeScope ? lakePreview?.source ?? null : graphPreview;

  const [showSource, setShowSource] = useState(false);

  // Analyst-given document references, by source key — written in `source` fields instead of the label
  const [docRefs, setDocRefs] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    const keys = (extractionSource?.texts ?? []).map((t) => t.sourceKey).filter((k): k is string => !!k);
    if (keys.length === 0) { setDocRefs(new Map()); return; }
    let cancelled = false;
    getDocumentRefs(dossierId, keys)
      .then((refs) => { if (!cancelled) setDocRefs(refs); })
      .catch(() => { /* DB closed (reload, migration): references stay empty */ });
    return () => { cancelled = true; };
  }, [extractionSource, dossierId]);

  const handleReferenceChange = async (sourceKey: string, reference: string) => {
    const stored = await saveDocumentRef(dossierId, sourceKey, reference);
    setDocRefs((prev) => {
      const next = new Map(prev);
      if (stored) next.set(sourceKey, stored); else next.delete(sourceKey);
      return next;
    });
  };

  const sourceWithRefs = useMemo<ExtractionSource | null>(() => extractionSource && {
    ...extractionSource,
    texts: extractionSource.texts.map((t) => (t.sourceKey && docRefs.has(t.sourceKey) ? { ...t, reference: docRefs.get(t.sourceKey) } : t)),
  }, [extractionSource, docRefs]);

  const renderSourceList = () => (sourceWithRefs?.texts ?? []).map((src, i) => (
    <SourceAccordion
      key={src.sourceKey ?? i}
      label={src.elementLabel}
      content={src.content}
      reference={src.reference}
      onReferenceChange={src.sourceKey ? (ref) => void handleReferenceChange(src.sourceKey!, ref) : undefined}
    />
  ));
  const [mergeEntity, setMergeEntity] = useState<ExtractedEntity | null>(null);
  const [contextPreviewRawData, setContextPreviewRawData] = useState<string | null>(null);
  // Built once per extraction (graph PII + PII found in this document itself),
  // then reused for both the privacy preview and the actual request — never
  // recomputed independently, so the preview can't drift from what is sent.
  const sanitizePrepRef = useRef<ExtractionSanitizePrep | null>(null);
  const [reExtracting, setReExtracting] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  // Why the last extraction failed (provider error…), shown under the button
  const [extractionError, setExtractionError] = useState<string | null>(null);
  useEffect(() => { setExtractionError(null); }, [extractionSource]);
  // Non-blocking warning: the file was read, but only in part (PDF page cap).
  const [fileNotice, setFileNotice] = useState<string | null>(null);
  const [chunkProgress, setChunkProgress] = useState<{ done: number; total: number } | null>(null);
  // Built only while the privacy preview is open — never in the render path otherwise.
  const previewContext = useMemo(
    () => (contextPreviewRawData ? buildGraphContext(dossierId) : null),
    [contextPreviewRawData, dossierId],
  );

  const [fileLoading, setFileLoading] = useState(false);
  const [scannedFiles, setScannedFiles] = useState<File[]>([]);
  const [sourceFiles, setSourceFiles] = useState<File[]>([]);
  const [attachSources, setAttachSources] = useState(true);
  const [ocrLoading, setOcrLoading] = useState(false);
  const [scannedAssets, setScannedAssets] = useState<{ assetId: string; filename: string; elementLabel: string }[]>([]);
  const [assetOcrLoading, setAssetOcrLoading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | undefined>(undefined);

  // ─── File drop handling ────────────────────────────────────

  const handleFiles = useCallback(async (files: File[]) => {
    setFileError(null);
    setFileNotice(null);
    setScannedFiles([]);
    setSourceFiles(files);
    setFileLoading(true);
    try {
      const texts: ExtractionSource['texts'] = [];
      const scanned: File[] = [];
      const errors: string[] = [];
      const truncations: string[] = [];
      for (const file of files) {
        try {
          const result = await readFileText(file);
          if (result.isScanned) {
            scanned.push(file);
          } else {
            texts.push({ elementLabel: result.filename, content: result.content, sourceKey: await hashFile(file) });
            if (result.truncated) {
              truncations.push(t('pdf_truncated', {
                filename: result.filename,
                read: result.truncated.read,
                total: result.truncated.total,
              }));
            }
          }
        } catch (err) {
          const ext = file.name.split('.').pop()?.toLowerCase();
          if (ext !== 'pdf' && ext !== 'txt' && ext !== 'md' && ext !== 'csv' && ext !== 'docx'
              && ext !== 'jpg' && ext !== 'jpeg' && ext !== 'png' && ext !== 'webp' && ext !== 'gif' && ext !== 'bmp') {
            errors.push(`${file.name}: ${t('unsupported_file')}`);
          } else {
            errors.push(`${file.name}: ${(err as Error).message}`);
          }
        }
      }
      if (texts.length > 0) {
        setExtractionSource({ elementIds: [], texts });
      }
      if (scanned.length > 0) {
        setScannedFiles(scanned);
      }
      if (errors.length > 0) {
        setFileError(errors.join('\n'));
      }
      setFileNotice(truncations.length > 0 ? truncations.join('\n') : null);
    } finally {
      setFileLoading(false);
    }
  }, [setExtractionSource, t]);

  const handleOcr = useCallback(async () => {
    if (scannedFiles.length === 0 || !synapseConfig) return;
    setOcrLoading(true);
    setFileError(null);
    try {
      const texts: ExtractionSource['texts'] = [];
      for (const file of scannedFiles) {
        const images = await renderFileToImages(file);
        const text = await ocrWithVision(synapseConfig, images, abortRef.current?.signal);
        if (text.trim()) {
          texts.push({ elementLabel: `${file.name} (OCR)`, content: text, sourceKey: await hashFile(file) });
        }
      }
      if (texts.length === 0) {
        setFileError(t('ocr_failed'));
        return;
      }
      // Merge with existing extraction source if any
      const existing = useNeuroneStore.getState().extractionSource;
      const merged: ExtractionSource = {
        elementIds: existing?.elementIds ?? [],
        texts: [...(existing?.texts ?? []), ...texts],
      };
      setExtractionSource(merged);
      setScannedFiles([]);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setFileError((err as Error).message);
      }
    } finally {
      setOcrLoading(false);
    }
  }, [scannedFiles, synapseConfig, setExtractionSource, t]);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length > 0) void handleFiles(files);
  }, [handleFiles]);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(true);
  }, []);

  const handleDragLeave = useCallback(() => {
    setDragOver(false);
  }, []);

  const handleFileInput = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length > 0) void handleFiles(files);
    if (e.target) e.target.value = '';
  }, [handleFiles]);

  // Find existing element label for duplicate warning.
  // Returns undefined if the matched element was deleted since extraction.
  const getExistingLabel = (entity: ExtractedEntity): string | undefined => {
    if (!entity.matchedElementId) return undefined;
    const el = elements.find((e: any) => e.id === entity.matchedElementId);
    return el?.label;
  };

  // ─── Extract ─────────────────────────────────────────────

  const runExtraction = async (source?: ExtractionSource) => {
    const activeSource = source ?? extractionSource;
    if (!synapseConfig || !activeSource) return;

    setExtractionLoading(true);
    try {
      abortRef.current = new AbortController();

      // Reuse the map built by handleExtract (privacy preview or not) — never
      // rebuild independently, so what's sent always matches what was shown.
      const { sanitizationEnabled, sanitizationMode } = useNeuroneStore.getState();
      let prep = sanitizePrepRef.current;
      if (!prep && isRemoteEndpoint(synapseConfig) && sanitizationEnabled) {
        setExtractionPhase('sanitizing');
        prep = await prepareExtractionSanitizeMap(buildGraphContext(dossierId), sanitizationMode, activeSource);
      }
      sanitizePrepRef.current = null;

      setExtractionPhase('extracting');
      const result = await extractEntities(
        synapseConfig,
        activeSource,
        abortRef.current.signal,
        prep?.map ?? null,
        prep ? prep.glinerResult : undefined,
        // Large documents go out in several requests — show which one is running
        { onChunkProgress: (done, total) => setChunkProgress(total > 1 ? { done, total } : null) },
      );
      // Detect duplicates against existing graph
      const enriched = detectDuplicates(result.entities);
      setExtractionResults(enriched, result.relationships, result.events, result.documentType);
    } catch (error) {
      if (!isAbortError(error)) {
        console.error('[neurone] Extraction failed:', error);
        setExtractionError(errorMessage(error));
      }
    } finally {
      setExtractionLoading(false);
      setExtractionPhase('idle');
      setChunkProgress(null);
    }
  };

  const handleExtract = async (source?: ExtractionSource) => {
    const activeSource = source ?? extractionSource;
    if (!synapseConfig || !activeSource) return;

    // Disable the button and show a phase indicator for the whole flow —
    // including the sanitize-map prep below, which can take a while
    // (local GLiNER pass) and used to run silently before this fix.
    setExtractionLoading(true);
    setExtractionError(null);
    try {
      // Build (and extend with this document's own PII) the sanitize map up front,
      // for cloud providers with sanitization on — before anything is previewed or sent.
      const { sanitizationEnabled, sanitizationMode } = useNeuroneStore.getState();
      if (isRemoteEndpoint(synapseConfig) && sanitizationEnabled) {
        setExtractionPhase('sanitizing');
        sanitizePrepRef.current = await prepareExtractionSanitizeMap(buildGraphContext(dossierId), sanitizationMode, activeSource);
      } else {
        sanitizePrepRef.current = null;
      }

      // Cloud providers: show context preview first (if enabled) — processing
      // is done for now, hand control back to the user before sending anything.
      const cloudPreview = useNeuroneStore.getState().cloudPreviewEnabled;
      if (isRemoteEndpoint(synapseConfig) && cloudPreview) {
        setContextPreviewRawData(aggregateSourceText(activeSource));
        return;
      }

      setExtractionPhase('extracting');
      await runExtraction(activeSource);
    } catch (error) {
      if (!isAbortError(error)) {
        console.error('[neurone] Extraction preparation failed:', error);
        setExtractionError(errorMessage(error));
      }
    } finally {
      setExtractionLoading(false);
      setExtractionPhase('idle');
    }
  };

  // ─── Accept / Reject / Merge ─────────────────────────────

  // Source options for acceptEntity/mergeIntoElement: link to media (graph relation) and/or
  // anchored media label in the `source` field. Cumulable — both can be active at once.
  const sourcePartsOf = (...names: string[]): string[] =>
    extractionLabelSource ? sourcePartsFor(sourceWithRefs, names) : [];

  // With MarkNeurone, the source is the passage. Accepted one by one: a
  // validated passage; all at once: a passage to check in the reader.
  const passagesOf = (status: PassageContext['status']): PassageContext | undefined =>
    extractionLabelSource ? { source: sourceWithRefs, status } : undefined;

  const buildSourceOptions = (entity: ExtractedEntity, status: PassageContext['status'] = 'validated'): AcceptEntitySourceOptions => ({
    sourceElementIds: extractionCreateLink ? (extractionSource?.elementIds ?? []) : [],
    sourceParts: sourcePartsOf(entity.name),
    passages: passagesOf(status),
  });

  // Build name→elementId map for all accepted/merged entities (for relationship/event creation)
  const buildAcceptedMap = (): Map<string, string> => {
    const map = new Map<string, string>();
    if (!extractionResults) return map;
    for (const e of extractionResults) {
      if ((e.status === 'accepted' || e.status === 'merged') && e.matchedElementId) {
        map.set(e.name, e.matchedElementId);
      }
    }
    return map;
  };

  // ─── Tab management ──────────────────────────────────────
  //
  // ZN auto-adds created elements to the active tab. To avoid placing
  // new extraction elements inside a filtered tab, we switch to "Tous"
  // (activeTabId = null) before any accept operation.

  /** Switch to "Tous" tab so new elements land outside any tab filter. */
  const ensureAllTab = () => {
    const tabStore = getHostAPI().stores.useTabStore;
    if (!tabStore) return; // external plugin without useTabStore
    const { activeTabId, setActiveTab } = tabStore.getState();
    if (activeTabId !== null) setActiveTab(null);
  };

  // ─── Positioning: grid to the right of existing graph ────
  //
  // Anchor is computed once (on first use per extraction session) so that
  // subsequent calls — single accepts, bulk, source docs — all share the
  // same origin and a single auto-incrementing counter, producing a clean
  // contiguous grid with no overlaps.

  const GRID_GAP_X = 160;
  const GRID_GAP_Y = 120;
  const GRID_COLS = 5;
  const GRAPH_MARGIN = 250;

  /** Anchor point: computed once, then reused for the whole extraction. */
  const gridAnchorRef = useRef<{ x: number; y: number } | null>(null);
  /** Shared counter across all placement calls (single accept, bulk, docs). */
  const gridIndexRef = useRef(0);

  /** Compute anchor from current graph bounds (called once). */
  const ensureAnchor = (): { x: number; y: number } => {
    if (gridAnchorRef.current) return gridAnchorRef.current;
    const els: any[] = getHostAPI().stores.useDossierStore.getState().elements;
    let maxX = 0;
    let minY = 200;
    for (const el of els) {
      const pos = el.position;
      if (pos && typeof pos.x === 'number') {
        if (pos.x > maxX) maxX = pos.x;
        if (typeof pos.y === 'number' && pos.y < minY) minY = pos.y;
      }
    }
    gridAnchorRef.current = { x: maxX + GRAPH_MARGIN, y: minY };
    return gridAnchorRef.current;
  };

  /** Return next position from the shared grid counter. */
  const nextGridPosition = (): { x: number; y: number } => {
    const anchor = ensureAnchor();
    const i = gridIndexRef.current++;
    return {
      x: anchor.x + (i % GRID_COLS) * GRID_GAP_X,
      y: anchor.y + Math.floor(i / GRID_COLS) * GRID_GAP_Y,
    };
  };

  /** Return N positions from the shared grid counter. */
  const reserveGridPositions = (count: number): { x: number; y: number }[] => {
    return Array.from({ length: count }, () => nextGridPosition());
  };

  // Track which relationships/events have already been created to avoid duplicates
  const createdRelations = useRef(new Set<string>());
  const createdEvents = useRef(new Set<string>());
  // Results cleared (new extraction, MarkNeurone's reader, Clear): what was
  // created for the previous ones no longer counts.
  useEffect(() => {
    if (extractionResults) return;
    createdRelations.current.clear();
    createdEvents.current.clear();
    gridAnchorRef.current = null;
    gridIndexRef.current = 0;
  }, [extractionResults]);

  // Create relationships where both ends are in the nameToId map
  const createRelationshipsForMap = async (nameToId: Map<string, string>, status: PassageContext['status'] = 'validated') => {
    if (!extractionRelationships) return;
    for (const rel of extractionRelationships) {
      const key = `${rel.fromEntity}→${rel.type}→${rel.toEntity}`;
      if (createdRelations.current.has(key)) continue;
      if (nameToId.has(rel.fromEntity) && nameToId.has(rel.toEntity)) {
        await acceptRelationship(rel, nameToId, sourcePartsOf(rel.fromEntity, rel.toEntity), passagesOf(status));
        createdRelations.current.add(key);
      }
    }
  };

  // Create events for entities in the nameToId map
  const createEventsForMap = async (nameToId: Map<string, string>, status: PassageContext['status'] = 'validated') => {
    if (!extractionEvents || extractionEvents.length === 0) return;
    const pending = extractionEvents.filter((ev) => {
      const key = `${ev.entity}→${ev.date}→${ev.label}`;
      if (createdEvents.current.has(key)) return false;
      if (!nameToId.has(ev.entity)) return false;
      createdEvents.current.add(key);
      return true;
    });
    if (pending.length > 0) await acceptEvents(pending, nameToId, (ev) => sourcePartsOf(ev.entity), passagesOf(status));
  };

  const handleAccept = async (entity: ExtractedEntity) => {
    ensureAllTab();
    const pos = nextGridPosition();
    const elementId = await acceptEntity(entity, dossierId, pos, buildSourceOptions(entity));
    updateEntityStatus(entity.id, 'accepted', elementId);

    // Now check if any relationships/events can be created with existing accepted entities
    const nameToId = buildAcceptedMap();
    nameToId.set(entity.name, elementId);
    await createRelationshipsForMap(nameToId);
    await createEventsForMap(nameToId);
  };

  const handleReject = (entity: ExtractedEntity) => {
    updateEntityStatus(entity.id, 'rejected');
  };

  const handleMerge = (entity: ExtractedEntity) => {
    setMergeEntity(entity);
  };

  /** Build candidate list for the MergeDialog from existing graph elements. */
  const buildMergeCandidates = (entity: ExtractedEntity): MatchCandidate[] => {
    const allElements: any[] = getHostAPI().stores.useDossierStore.getState().elements
      .filter((e: any) => !e.isGroup && !e.isAnnotation);
    const candidates: MatchCandidate[] = [];

    // 1. Pre-matched element (from detectDuplicates)
    if (entity.matchedElementId) {
      const el = allElements.find((e: any) => e.id === entity.matchedElementId);
      if (el) {
        candidates.push({
          id: el.id,
          label: el.label,
          tags: el.tags ?? [],
          similarity: entity.matchSimilarity ?? 0.7,
          source: entity.suggestedMatch ? 'llm' : 'algo',
          properties: (el.properties ?? []).map((p: any) => ({ key: p.key, value: String(formatPropertyValue(p) ?? '') })),
          notes: el.notes ?? '',
          date: el.date ? formatLocalDate(new Date(el.date)) : null,
        });
      }
    }

    // 2. LLM-suggested match (if different from pre-matched)
    if (entity.suggestedMatch) {
      const alreadyAdded = candidates.some((c) => c.label === entity.suggestedMatch);
      if (!alreadyAdded) {
        const el = allElements.find((e: any) => e.label === entity.suggestedMatch);
        if (el) {
          candidates.push({
            id: el.id,
            label: el.label,
            tags: el.tags ?? [],
            similarity: 0.9,
            source: 'llm',
            properties: (el.properties ?? []).map((p: any) => ({ key: p.key, value: String(formatPropertyValue(p) ?? '') })),
            notes: el.notes ?? '',
            date: el.date ? formatLocalDate(new Date(el.date)) : null,
          });
        }
      }
    }

    // Sort by similarity descending
    candidates.sort((a, b) => b.similarity - a.similarity);
    return candidates;
  };

  const handleMergeDiff = async (targetId: string, selection: MergeSelection) => {
    if (!mergeEntity) return;
    await mergeIntoElement(mergeEntity, targetId, selection, buildSourceOptions(mergeEntity));
    updateEntityStatus(mergeEntity.id, 'merged', targetId);

    // Create relationships/events involving the merged entity
    const nameToId = buildAcceptedMap();
    nameToId.set(mergeEntity.name, targetId);
    await createRelationshipsForMap(nameToId);
    await createEventsForMap(nameToId);

    setMergeEntity(null);
  };

  const handleMergeCreateNew = async () => {
    if (!mergeEntity) return;
    // Create as new element (same as accept)
    ensureAllTab();
    const pos = nextGridPosition();
    const elementId = await acceptEntity(mergeEntity, dossierId, pos, buildSourceOptions(mergeEntity));
    updateEntityStatus(mergeEntity.id, 'accepted', elementId);

    const nameToId = buildAcceptedMap();
    nameToId.set(mergeEntity.name, elementId);
    await createRelationshipsForMap(nameToId);
    await createEventsForMap(nameToId);

    setMergeEntity(null);
  };

  // ─── Bulk accept ─────────────────────────────────────────

  const handleBulkAccept = async () => {
    if (!extractionResults) return;
    ensureAllTab();
    const pending = extractionResults.filter(
      (e) => e.status === 'pending' && e.confidence >= 80 && !e.matchedElementId,
    );

    // Start from already-accepted entities so relationships can bridge old + new
    const nameToId = buildAcceptedMap();
    const positions = reserveGridPositions(pending.length);
    for (let i = 0; i < pending.length; i++) {
      const entity = pending[i];
      const elementId = await acceptEntity(entity, dossierId, positions[i], buildSourceOptions(entity, 'suggested'));
      updateEntityStatus(entity.id, 'accepted', elementId);
      nameToId.set(entity.name, elementId);
    }

    // Create relationships where both ends are accepted
    await createRelationshipsForMap(nameToId, 'suggested');
    // Create events for accepted entities
    await createEventsForMap(nameToId, 'suggested');

    // Attach source files as Document elements
    if (attachSources && sourceFiles.length > 0) {
      const { createElement, createLink, addAsset } = getHostAPI().stores.useDossierStore.getState();
      const acceptedIds = Array.from(nameToId.values());
      const docPositions = reserveGridPositions(sourceFiles.length);
      for (let fi = 0; fi < sourceFiles.length; fi++) {
        const file = sourceFiles[fi];
        const docElement = await createElement(file.name, docPositions[fi], {
          tags: [resolveTypeTag('document'), 'source:neurone'],
          source: 'neurone:extraction',
        } as any);
        await addAsset(docElement.id, file);
        for (const entityId of acceptedIds) {
          await createLink(docElement.id, entityId, {
            label: 'source',
            tags: ['source:neurone'],
            source: 'neurone:extraction',
          } as any);
        }
      }
    }
  };

  // ─── Pending counts ──────────────────────────────────────

  const pendingCount = extractionResults?.filter((e) => e.status === 'pending').length ?? 0;
  const autoAcceptCount = extractionResults?.filter(
    (e) => e.status === 'pending' && e.confidence >= 80 && !e.matchedElementId,
  ).length ?? 0;

  // ─── Re-extract PDF text from OPFS ──────────────────────

  const handleReExtract = async (assetIds: string[]) => {
    setReExtracting(true);
    setFileError(null);
    const scanned: { assetId: string; filename: string; elementLabel: string }[] = [];
    try {
      const sourcePreview = selectionPreview;
      for (const assetId of assetIds) {
        const result = await reExtractAssetText(assetId);
        if (result.isScanned) {
          const meta = sourcePreview?.assetsWithoutText?.find((a) => a.assetId === assetId);
          scanned.push({
            assetId,
            filename: meta?.filename ?? assetId,
            elementLabel: meta?.elementLabel ?? '',
          });
        }
      }
      setScannedAssets(scanned);
      // Force re-aggregation to pick up newly extracted text
      setAggregateVersion((v) => v + 1);
    } finally {
      setReExtracting(false);
    }
  };

  const handleOcrAssets = async () => {
    if (scannedAssets.length === 0 || !synapseConfig) return;
    setAssetOcrLoading(true);
    setFileError(null);
    try {
      abortRef.current = new AbortController();
      for (const a of scannedAssets) {
        await ocrAssetWithVision(a.assetId, synapseConfig, abortRef.current.signal);
      }
      setScannedAssets([]);
      setAggregateVersion((v) => v + 1);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setFileError((err as Error).message);
      }
    } finally {
      setAssetOcrLoading(false);
    }
  };

  // ─── Extract from current selection ─────────────────────

  const handleExtractFromSelection = () => {
    if (!selectionPreview || !synapseConfig) return;
    setExtractionSource(selectionPreview);
    void handleExtract(selectionPreview);
  };

  // ─── No source selected ──────────────────────────────────

  if (!extractionSource) {
    return (
      <div className="flex flex-col h-full">
        {selectionPreview ? (
          <div className="flex flex-col h-full">
            {/* Selection summary */}
            <div className="px-3 py-3 border-b border-border-default">
              <p className="text-xs text-text-secondary mb-2">
                {lakePreview && lakeScope ? (
                  t('lake_scope_line', {
                    what: t(`lake_scope_${lakePreview.scope.source}`),
                    count: lakePreview.scope.ids.length,
                    total: lakePreview.scope.total,
                  })
                ) : (
                  <>
                    {selectionPreview.elementIds.length} {t('elements').toLowerCase()} selectionne{selectionPreview.elementIds.length > 1 ? 's' : ''}
                    {selectionPreview.texts.length > 0 && (
                      <> — {selectionPreview.texts.length} {t('sources')}</>
                    )}
                  </>
                )}
              </p>

              {selectionPreview.texts.length > 0 && (
                <div className="max-h-32 overflow-y-auto mb-3">
                  {selectionPreview.texts.map((t, i) => (
                    <div key={i} className="text-xs text-text-tertiary mb-1 truncate">
                      <span className="font-medium text-text-secondary">{t.elementLabel}</span>
                      <span className="ml-1">— {t.content.slice(0, 80)}{t.content.length > 80 ? '...' : ''}</span>
                    </div>
                  ))}
                </div>
              )}

              {selectionPreview.assetsWithoutText && selectionPreview.assetsWithoutText.length > 0 && (
                <div className="mb-3">
                  {selectionPreview.assetsWithoutText.map((a, i) => (
                    <div key={i} className="text-xs text-warning mb-1 truncate">
                      {a.filename} — {t('text_not_extracted')}
                    </div>
                  ))}
                  <button
                    onClick={() => void handleReExtract(selectionPreview.assetsWithoutText!.map((a) => a.assetId))}
                    disabled={reExtracting}
                    className="mt-1 flex items-center gap-1 text-xs text-text-secondary hover:text-text-primary disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${reExtracting ? 'animate-spin' : ''}`} />
                    {reExtracting ? t('re_extracting') : t('re_extract_text')}
                  </button>
                </div>
              )}

              {scannedAssets.length > 0 && (
                <div className="mb-3 border border-border-default rounded p-3">
                  <div className="flex items-start gap-2 mb-2">
                    <FileWarning className="w-4 h-4 text-warning shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-text-primary">{t('scanned_pdf_detected')}</p>
                      <p className="text-xs text-text-secondary mt-0.5">{t('scanned_pdf_hint')}</p>
                      <div className="mt-1.5">
                        {scannedAssets.map((a) => (
                          <div key={a.assetId} className="text-xs text-text-tertiary truncate">{a.filename}</div>
                        ))}
                      </div>
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={() => void handleOcrAssets()}
                      disabled={assetOcrLoading || !synapseConfig}
                      className="flex-1 px-3 py-1.5 text-xs font-medium text-white bg-accent rounded hover:bg-accent/90 disabled:opacity-50 flex items-center justify-center gap-1.5"
                    >
                      {assetOcrLoading ? (
                        <>
                          <Loader2 className="w-3 h-3 animate-spin" />
                          {t('ocr_loading')}
                        </>
                      ) : (
                        <>{t('try_ocr')}</>
                      )}
                    </button>
                    <button
                      onClick={() => setScannedAssets([])}
                      disabled={assetOcrLoading}
                      className="px-3 py-1.5 text-xs border border-border-default rounded hover:bg-bg-secondary text-text-primary disabled:opacity-50"
                    >
                      {t('cancel')}
                    </button>
                  </div>
                </div>
              )}

              {selectionPreview.texts.length > 0 ? (
                <button
                  onClick={handleExtractFromSelection}
                  disabled={!synapseConfig}
                  className="w-full px-3 py-2 text-sm font-medium text-white bg-accent rounded hover:bg-accent/90 disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  <Scan className="w-3.5 h-3.5" />
                  {t('extract_entities')}
                </button>
              ) : (
                <p className="text-xs text-text-tertiary">
                  {t('no_text_available')}
                </p>
              )}

              {/* Separator + file drop */}
              <div className="flex items-center gap-2 my-3">
                <div className="flex-1 border-t border-border-default" />
                <span className="text-xs text-text-tertiary">{t('drop_or_select')}</span>
                <div className="flex-1 border-t border-border-default" />
              </div>

              <div
                onDrop={handleDrop}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                className={`w-full border border-dashed rounded p-3 text-center transition-colors ${
                  dragOver ? 'border-accent bg-accent/5' : 'border-border-default'
                }`}
              >
                {fileLoading ? (
                  <div className="flex items-center justify-center gap-2 text-xs text-text-secondary">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  </div>
                ) : (
                  <>
                    <p className="text-xs text-text-tertiary mb-1">{t('drop_file')}</p>
                    <button
                      onClick={() => fileInputRef.current?.click()}
                      className="text-xs text-accent hover:text-accent/80"
                    >
                      {t('browse_file')}
                    </button>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".pdf,.txt,.md,.csv,.docx,.jpg,.jpeg,.png,.webp,.gif,.bmp"
                      multiple
                      onChange={handleFileInput}
                      className="hidden"
                    />
                  </>
                )}
              </div>

              {fileError && (
                <p className="text-xs text-error mt-2">{fileError}</p>
              )}

              {fileNotice && (
                <p className="text-xs text-warning mt-2 whitespace-pre-line">{fileNotice}</p>
              )}

              {/* Scanned PDF detected — OCR proposal (selection context) */}
              {scannedFiles.length > 0 && (
                <div className="mt-3 border border-border-default rounded p-3">
                  <div className="flex items-start gap-2 mb-2">
                    <FileWarning className="w-4 h-4 text-warning shrink-0 mt-0.5" />
                    <div>
                      <p className="text-xs font-medium text-text-primary">{t('scanned_pdf_detected')}</p>
                      <p className="text-xs text-text-secondary mt-0.5">{t('scanned_pdf_hint')}</p>
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={() => void handleOcr()}
                      disabled={ocrLoading || !synapseConfig}
                      className="flex-1 px-3 py-1.5 text-xs font-medium text-white bg-accent rounded hover:bg-accent/90 disabled:opacity-50 flex items-center justify-center gap-1.5"
                    >
                      {ocrLoading ? (
                        <>
                          <Loader2 className="w-3 h-3 animate-spin" />
                          {t('ocr_loading')}
                        </>
                      ) : (
                        <>{t('try_ocr')}</>
                      )}
                    </button>
                    <button
                      onClick={() => setScannedFiles([])}
                      disabled={ocrLoading}
                      className="px-3 py-1.5 text-xs border border-border-default rounded hover:bg-bg-secondary text-text-primary disabled:opacity-50"
                    >
                      {t('cancel')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div
            className={`flex flex-col h-full items-center justify-center p-4 text-center ${
              dragOver ? 'bg-accent/5' : ''
            }`}
            onDrop={handleDrop}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
          >
            <Scan className="w-6 h-6 text-text-tertiary mb-2" />
            <p className="text-sm text-text-tertiary mb-4">
              {!lakeScope
                ? t('extract_selection')
                : lakeScope.reason
                ? t(`lake_scope_${lakeScope.reason}`)
                : lakeScope.source === 'none'
                ? t('lake_scope_none', { total: lakeScope.total })
                : t('lake_scope_line', { what: t(`lake_scope_${lakeScope.source}`), count: lakeScope.ids.length, total: lakeScope.total })}
            </p>

            {/* File drop zone */}
            <div
              className={`w-full border border-dashed rounded p-4 transition-colors ${
                dragOver ? 'border-accent bg-accent/5' : 'border-border-default'
              }`}
            >
              {fileLoading ? (
                <div className="flex items-center justify-center gap-2 text-xs text-text-secondary">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  {t('extracting')}
                </div>
              ) : (
                <>
                  <Upload className="w-5 h-5 text-text-tertiary mx-auto mb-1" />
                  <p className="text-xs text-text-tertiary mb-2">{t('drop_file')}</p>
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    className="text-xs text-accent hover:text-accent/80"
                  >
                    {t('browse_file')}
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".pdf,.txt,.md,.csv,.docx,.jpg,.jpeg,.png,.webp,.gif,.bmp"
                    multiple
                    onChange={handleFileInput}
                    className="hidden"
                  />
                </>
              )}
            </div>

            {fileError && (
              <p className="text-xs text-error mt-2">{fileError}</p>
            )}

            {fileNotice && (
              <p className="text-xs text-warning mt-2 whitespace-pre-line">{fileNotice}</p>
            )}

            {/* Scanned PDF detected — OCR proposal */}
            {scannedFiles.length > 0 && (
              <div className="mt-3 border border-border-default rounded p-3">
                <div className="flex items-start gap-2 mb-2">
                  <FileWarning className="w-4 h-4 text-warning shrink-0 mt-0.5" />
                  <div>
                    <p className="text-xs font-medium text-text-primary">{t('scanned_pdf_detected')}</p>
                    <p className="text-xs text-text-secondary mt-0.5">{t('scanned_pdf_hint')}</p>
                  </div>
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() => void handleOcr()}
                    disabled={ocrLoading || !synapseConfig}
                    className="flex-1 px-3 py-1.5 text-xs font-medium text-white bg-accent rounded hover:bg-accent/90 disabled:opacity-50 flex items-center justify-center gap-1.5"
                  >
                    {ocrLoading ? (
                      <>
                        <Loader2 className="w-3 h-3 animate-spin" />
                        {t('ocr_loading')}
                      </>
                    ) : (
                      <>{t('try_ocr')}</>
                    )}
                  </button>
                  <button
                    onClick={() => setScannedFiles([])}
                    disabled={ocrLoading}
                    className="px-3 py-1.5 text-xs border border-border-default rounded hover:bg-bg-secondary text-text-primary disabled:opacity-50"
                  >
                    {t('cancel')}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      {/* Source summary header */}
      <div className="flex items-center border-b border-border-default shrink-0">
        <button
          onClick={() => setShowSource(!showSource)}
          className="flex items-center gap-1 flex-1 px-3 py-2 text-xs text-text-secondary hover:text-text-primary"
        >
          <ChevronDown
            className={`w-3 h-3 shrink-0 transition-transform ${showSource ? 'rotate-180' : ''}`}
          />
          <span>
            {extractionSource.elementIds.length > 0
              ? `${extractionSource.texts.length} source${extractionSource.texts.length > 1 ? 's' : ''} (${extractionSource.elementIds.length} element${extractionSource.elementIds.length > 1 ? 's' : ''})`
              : `${extractionSource.texts.length} ${extractionSource.texts.length > 1 ? t('files') : t('file_source')}${extractionSource.texts.length === 1 ? ': ' + (extractionSource.texts[0]?.elementLabel ?? '') : ''}`
            }
            {extractionDocumentType && extractionDocumentType !== 'autre' && (
              <span className="ml-1.5 px-1.5 py-0.5 text-[10px] font-medium bg-bg-tertiary rounded">
                {t(`doc_${extractionDocumentType}`)}
              </span>
            )}
          </span>
        </button>
        {!extractionResults && !extractionLoading && (
          <button
            onClick={() => setExtractionSource(null)}
            className="flex items-center gap-1 px-2 py-1 mr-2 text-xs text-text-tertiary hover:text-text-primary"
            title={t('change_selection')}
          >
            <ArrowLeft className="w-3 h-3" />
            {t('change')}
          </button>
        )}
      </div>

      {/* Source list + extract button (before results) */}
      {!extractionResults && (
        <div className="flex flex-col flex-1 min-h-0">
          {showSource && (
            <div className="flex-1 overflow-y-auto px-3 py-2">
              {renderSourceList()}
            </div>
          )}
          <div className="px-3 py-2 border-t border-border-default shrink-0 space-y-2">
            {sourceFiles.length > 0 && (
              <label className="flex items-center gap-1.5 cursor-pointer text-xs text-text-secondary">
                <input
                  type="checkbox"
                  checked={attachSources}
                  onChange={(e) => setAttachSources(e.target.checked)}
                  className="shrink-0"
                />
                {t('attach_sources')}
              </label>
            )}
            <button
              onClick={() => void handleExtract()}
              disabled={extractionLoading || !synapseConfig}
              className="w-full px-3 py-2 text-sm font-medium text-white bg-accent rounded hover:bg-accent/90 disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {extractionLoading ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  {extractionPhase === 'sanitizing'
                    ? t('extraction_phase_sanitizing')
                    : chunkProgress
                      ? t('extracting_chunk', { done: chunkProgress.done, total: chunkProgress.total })
                      : t('extracting')}
                </>
              ) : (
                <>
                  <Scan className="w-3.5 h-3.5" />
                  {t('extract_entities')}
                </>
              )}
            </button>
            {extractionError && !extractionLoading && (
              <div className="px-2 py-1.5 border border-border-default rounded bg-error/5">
                <div className="flex items-center gap-1.5 text-xs font-medium text-error">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  {t('extraction_failed')}
                </div>
                <p className="text-xs text-text-secondary mt-1 whitespace-pre-line break-words">{extractionError}</p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Results */}
      {extractionResults && (
        <>
          {/* Sources stay reachable after extraction, to give or fix their reference before accepting */}
          {showSource && (
            <div className="max-h-48 overflow-y-auto px-3 py-2 border-b border-border-default shrink-0">
              {renderSourceList()}
            </div>
          )}
          {/* Bulk actions */}
          <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-border-default text-xs">
            {pendingCount > 0 && autoAcceptCount > 0 && (
              <button
                onClick={() => void handleBulkAccept()}
                className="px-2 py-1 text-xs font-medium border border-border-default rounded hover:bg-bg-secondary text-text-primary"
              >
                {t('bulk_accept')} ({autoAcceptCount})
              </button>
            )}
            {sourceFiles.length > 0 && (
              <label className="flex items-center gap-1.5 cursor-pointer text-text-secondary">
                <input
                  type="checkbox"
                  checked={attachSources}
                  onChange={(e) => setAttachSources(e.target.checked)}
                  className="shrink-0"
                />
                {t('attach_sources')}
              </label>
            )}
            <label className="flex items-center gap-1.5 cursor-pointer text-text-secondary" title={t('extraction_link_source_hint')}>
              <input
                type="checkbox"
                checked={extractionCreateLink}
                onChange={(e) => setExtractionCreateLink(e.target.checked)}
                className="shrink-0"
              />
              {t('extraction_link_source')}
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer text-text-secondary" title={t('extraction_label_source_hint')}>
              <input
                type="checkbox"
                checked={extractionLabelSource}
                onChange={(e) => setExtractionLabelSource(e.target.checked)}
                className="shrink-0"
              />
              {t('extraction_label_source')}
            </label>
            <span className="flex-1 text-text-tertiary text-right">
              {extractionResults.length} {t('entities')} — {pendingCount} {t('pending')}
            </span>
          </div>

          {/* Entity list */}
          <div className="flex-1 overflow-y-auto">
            {extractionResults.map((entity) => (
              <ExtractionRow
                key={entity.id}
                entity={entity}
                existingLabel={getExistingLabel(entity)}
                onAccept={() => void handleAccept(entity)}
                onReject={() => handleReject(entity)}
                onMerge={() => handleMerge(entity)}
                onRestore={() => updateEntityStatus(entity.id, 'pending')}
              />
            ))}
          </div>

          {/* Relationships summary */}
          {extractionRelationships && extractionRelationships.length > 0 && (
            <div className="border-t border-border-default px-3 py-2">
              <p className="text-xs font-medium text-text-secondary mb-1">
                {t('detected_relations')} ({extractionRelationships.length})
              </p>
              <div className="max-h-32 overflow-y-auto">
                {extractionRelationships.map((rel, i) => (
                  <p key={i} className="text-xs text-text-tertiary truncate">
                    {rel.fromEntity} → {rel.type} → {rel.toEntity} ({rel.confidence}%)
                    {rel.properties && rel.properties.length > 0 && (
                      <span className="text-text-tertiary">
                        {' — '}
                        {rel.properties.map((p) => `${p.key}: ${p.value}`).join(', ')}
                      </span>
                    )}
                  </p>
                ))}
              </div>
            </div>
          )}

          {/* Events summary */}
          {extractionEvents && extractionEvents.length > 0 && (
            <div className="border-t border-border-default px-3 py-2">
              <p className="text-xs font-medium text-text-secondary mb-1">
                {t('detected_events')} ({extractionEvents.length})
              </p>
              <div className="max-h-32 overflow-y-auto">
                {extractionEvents.map((ev, i) => (
                  <p key={i} className="text-xs text-text-tertiary truncate">
                    <Calendar className="w-3 h-3 inline mr-1" />
                    {ev.date}{ev.dateEnd ? ` — ${ev.dateEnd}` : ''}: {ev.label} ({ev.entity})
                  </p>
                ))}
              </div>
            </div>
          )}

          {/* Clear */}
          <div className="border-t border-border-default px-3 py-2">
            <button
              onClick={() => { createdRelations.current.clear(); createdEvents.current.clear(); gridAnchorRef.current = null; gridIndexRef.current = 0; clearExtraction(); }}
              className="flex items-center gap-1 text-xs text-text-tertiary hover:text-text-primary"
            >
              <Trash2 className="w-3 h-3" />
              {t('clear_results')}
            </button>
          </div>
        </>
      )}

      {/* Merge dialog */}
      {mergeEntity && (
        <MergeDialog
          entity={mergeEntity}
          candidates={buildMergeCandidates(mergeEntity)}
          onMerge={(targetId, selection) => void handleMergeDiff(targetId, selection)}
          onCreateNew={() => void handleMergeCreateNew()}
          onCancel={() => setMergeEntity(null)}
        />
      )}

      {/* Context preview for cloud providers */}
      {contextPreviewRawData && previewContext && (
        <ContextPreview
          rawData={contextPreviewRawData}
          context={previewContext}
          sanitizeMapOverride={sanitizePrepRef.current?.map ?? null}
          sanitizationWarning={
            !!synapseConfig && isRemoteEndpoint(synapseConfig) && useNeuroneStore.getState().sanitizationEnabled && !sanitizePrepRef.current?.glinerResult
              ? t('sanitization_gliner_hint')
              : undefined
          }
          onConfirm={() => {
            setContextPreviewRawData(null);
            void runExtraction();
          }}
          onCancel={() => {
            setContextPreviewRawData(null);
            sanitizePrepRef.current = null;
          }}
        />
      )}
    </div>
  );
}
