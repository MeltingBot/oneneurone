// ─── useNeurone hook ────────────────────────────────────────
//
// Convenience hook: loads conversations for current dossier,
// auto-saves the active conversation on changes (debounced).

import { useEffect, useRef } from 'react';
import { useNeuroneStore } from '../stores/neuroneStore.ts';

export function useNeurone(dossierId: string) {
  const mode = useNeuroneStore((s) => s.mode);
  const messages = useNeuroneStore((s) => s.messages);
  const currentConversationId = useNeuroneStore((s) => s.currentConversationId);
  const loadConversations = useNeuroneStore((s) => s.loadConversations);
  const saveCurrentConversation = useNeuroneStore((s) => s.saveCurrentConversation);
  const loadDossierOverride = useNeuroneStore((s) => s.loadDossierOverride);
  const clearDossierOverride = useNeuroneStore((s) => s.clearDossierOverride);
  const clearExtraction = useNeuroneStore((s) => s.clearExtraction);
  const loadImpulses = useNeuroneStore((s) => s.loadImpulses);
  const loadCoherenceReport = useNeuroneStore((s) => s.loadCoherenceReport);
  const loadDialogueInstructions = useNeuroneStore((s) => s.loadDialogueInstructions);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Load conversations + synapse override + impulses + coherence when dossier changes
  // Clear per-dossier state (extraction only)
  useEffect(() => {
    if (mode === 'zero') return;

    void loadConversations(dossierId);
    void loadDossierOverride(dossierId);
    void loadImpulses(dossierId);
    void loadCoherenceReport(dossierId);
    void loadDialogueInstructions(dossierId);
    // A source set for this dossier just before the panel mounted (context
    // menu, MarkNeurone's reader) is kept; another dossier's is cleared.
    if (useNeuroneStore.getState().extractionDossierId !== dossierId) clearExtraction();

    return () => {
      clearDossierOverride();
    };
  }, [dossierId, mode, loadConversations, loadDossierOverride, clearDossierOverride, clearExtraction, loadImpulses, loadCoherenceReport, loadDialogueInstructions]);

  // Auto-save active conversation (debounced 2s)
  useEffect(() => {
    if (mode === 'zero' || messages.length === 0) return;

    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      void saveCurrentConversation(dossierId);
    }, 2000);

    return () => clearTimeout(saveTimer.current);
  }, [messages, dossierId, mode, saveCurrentConversation]);

  return { mode, messages, currentConversationId };
}
