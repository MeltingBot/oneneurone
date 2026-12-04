// ─── Report Template Manager ────────────────────────────────
//
// Modal to create, edit and delete analyst-defined report templates.
// Templates are plain analyst prompts wrapped at generation time by a
// fixed frame (report-custom.md) — native register prompts are never
// exposed here.

import { useState, useRef } from 'react';
import { useTranslation } from '../hooks/useTranslation.ts';
import { X, Plus, Pencil, Trash2, Download, Upload } from 'lucide-react';
import { useNeuroneStore } from '../stores/neuroneStore.ts';
import { getHostAPI } from '../hostAPI.ts';
import type { CustomReportTemplate } from '../types/neurone.ts';

interface ReportTemplateManagerProps {
  onClose: () => void;
}

export function ReportTemplateManager({ onClose }: ReportTemplateManagerProps) {
  const { t } = useTranslation('neurone');
  const { generateUUID } = getHostAPI();
  const reportTemplates = useNeuroneStore((s) => s.reportTemplates);
  const saveReportTemplate = useNeuroneStore((s) => s.saveReportTemplate);
  const removeReportTemplate = useNeuroneStore((s) => s.removeReportTemplate);

  const [editing, setEditing] = useState<CustomReportTemplate | null>(null);
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [importError, setImportError] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const startNew = () => {
    setEditing({
      id: generateUUID(),
      name: '',
      prompt: t('template_skeleton'),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    setName('');
    setPrompt(t('template_skeleton'));
  };

  const startEdit = (template: CustomReportTemplate) => {
    setEditing(template);
    setName(template.name);
    setPrompt(template.prompt);
  };

  const handleSave = async () => {
    if (!editing || !name.trim() || !prompt.trim()) return;
    await saveReportTemplate({
      ...editing,
      name: name.trim(),
      prompt,
      updatedAt: new Date(),
    });
    setEditing(null);
  };

  // ─── Import / export (JSON file) ──────────────────────────

  const handleExport = () => {
    const payload = {
      type: 'oneneurone-report-templates',
      version: 1,
      templates: reportTemplates.map((tpl) => ({ name: tpl.name, prompt: tpl.prompt })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'oneneurone-report-templates.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = async (file: File) => {
    setImportError(false);
    try {
      const parsed = JSON.parse(await file.text());
      const list = Array.isArray(parsed) ? parsed : parsed?.templates;
      if (!Array.isArray(list)) throw new Error('invalid');

      let imported = 0;
      for (const item of list) {
        const tplName = typeof item?.name === 'string' ? item.name.trim() : '';
        const tplPrompt = typeof item?.prompt === 'string' ? item.prompt : '';
        if (!tplName || !tplPrompt.trim()) continue;

        // Same name (case-insensitive) → update in place, else create
        const current = useNeuroneStore.getState().reportTemplates;
        const existing = current.find((tpl) => tpl.name.toLowerCase() === tplName.toLowerCase());
        await saveReportTemplate(
          existing
            ? { ...existing, prompt: tplPrompt, updatedAt: new Date() }
            : {
                id: generateUUID(),
                name: tplName,
                prompt: tplPrompt,
                createdAt: new Date(),
                updatedAt: new Date(),
              },
        );
        imported++;
      }
      if (imported === 0) setImportError(true);
    } catch {
      setImportError(true);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="flex flex-col w-full max-w-2xl max-h-[80vh] m-4 bg-bg-primary border border-border-default rounded shadow-lg">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-2 border-b border-border-default shrink-0">
          <span className="text-sm font-semibold text-text-primary">
            {editing ? (editing.name ? t('template_edit') : t('template_new')) : t('template_manager_title')}
          </span>
          <button onClick={onClose} className="text-text-tertiary hover:text-text-primary">
            <X className="w-4 h-4" />
          </button>
        </div>

        {editing ? (
          /* ── Edit form ─────────────────────────────────── */
          <>
            <div className="flex-1 overflow-y-auto p-4 min-h-0 flex flex-col gap-3">
              <div>
                <label className="block text-xs font-medium text-text-primary mb-1">
                  {t('template_name')}
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t('template_name_placeholder')}
                  className="w-full px-2 py-1.5 text-sm rounded border border-border-default bg-bg-primary text-text-primary focus:outline-none focus:border-accent"
                />
              </div>
              <div className="flex-1 flex flex-col min-h-0">
                <label className="block text-xs font-medium text-text-primary mb-1">
                  {t('template_prompt')}
                </label>
                <textarea
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  rows={14}
                  className="w-full flex-1 px-2 py-1.5 text-sm font-mono rounded border border-border-default bg-bg-primary text-text-primary focus:outline-none focus:border-accent resize-y"
                />
                <p className="text-xs text-text-tertiary mt-1">
                  {t('template_prompt_hint')}
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2 px-4 py-2 border-t border-border-default shrink-0">
              <button
                onClick={() => setEditing(null)}
                className="px-3 py-1.5 text-xs border border-border-default rounded hover:bg-bg-secondary text-text-primary"
              >
                {t('cancel')}
              </button>
              <button
                onClick={() => void handleSave()}
                disabled={!name.trim() || !prompt.trim()}
                className="px-3 py-1.5 text-xs font-medium text-white bg-accent rounded hover:bg-accent/90 disabled:opacity-50"
              >
                {t('save')}
              </button>
            </div>
          </>
        ) : (
          /* ── Template list ─────────────────────────────── */
          <>
            <div className="flex-1 overflow-y-auto min-h-0">
              {reportTemplates.length === 0 ? (
                <p className="text-sm text-text-tertiary text-center py-8">
                  {t('template_empty')}
                </p>
              ) : (
                reportTemplates.map((tpl) => (
                  <div
                    key={tpl.id}
                    className="flex items-center gap-2 px-4 py-2 border-b border-border-default last:border-b-0 group"
                  >
                    <div className="flex-1 min-w-0">
                      <p className="text-sm text-text-primary truncate">{tpl.name}</p>
                      <p className="text-xs text-text-tertiary">
                        {new Date(tpl.updatedAt).toLocaleDateString()}
                      </p>
                    </div>
                    {deleteConfirmId === tpl.id ? (
                      <button
                        onClick={() => {
                          void removeReportTemplate(tpl.id);
                          setDeleteConfirmId(null);
                        }}
                        className="px-2 py-1 text-xs font-medium text-white bg-error rounded hover:bg-error/90"
                      >
                        {t('confirm_delete')}
                      </button>
                    ) : (
                      <>
                        <button
                          onClick={() => startEdit(tpl)}
                          className="p-1 text-text-tertiary hover:text-text-primary"
                          title={t('template_edit')}
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => setDeleteConfirmId(tpl.id)}
                          className="p-1 text-text-tertiary hover:text-error"
                          title={t('delete')}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                ))
              )}
            </div>
            {importError && (
              <p className="px-4 py-1.5 text-xs text-error border-t border-border-default">
                {t('template_import_error')}
              </p>
            )}
            <div className="flex justify-between items-center px-4 py-2 border-t border-border-default shrink-0">
              <div className="flex items-center gap-2">
                <button
                  onClick={startNew}
                  className="flex items-center gap-1 px-3 py-1.5 text-xs border border-border-default rounded hover:bg-bg-secondary text-text-primary"
                >
                  <Plus className="w-3 h-3" />
                  {t('template_new')}
                </button>
                <button
                  onClick={() => fileInputRef.current?.click()}
                  className="flex items-center gap-1 px-3 py-1.5 text-xs border border-border-default rounded hover:bg-bg-secondary text-text-primary"
                >
                  <Upload className="w-3 h-3" />
                  {t('template_import')}
                </button>
                <button
                  onClick={handleExport}
                  disabled={reportTemplates.length === 0}
                  className="flex items-center gap-1 px-3 py-1.5 text-xs border border-border-default rounded hover:bg-bg-secondary text-text-primary disabled:opacity-50"
                >
                  <Download className="w-3 h-3" />
                  {t('template_export')}
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleImportFile(file);
                    e.target.value = '';
                  }}
                />
              </div>
              <button
                onClick={onClose}
                className="px-3 py-1.5 text-xs border border-border-default rounded hover:bg-bg-secondary text-text-primary"
              >
                {t('close')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
