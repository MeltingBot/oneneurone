import { X, Shield, Check, AlertTriangle, ExternalLink } from 'lucide-react';
import { useTranslation } from '../hooks/useTranslation.ts';
import { useNeuroneStore } from '../stores/neuroneStore.ts';
import { PROVIDERS_LOCKED } from '../edition.ts';

export function PrivacyModal() {
  const showPrivacy = useNeuroneStore((s) => s.showPrivacy);
  const setShowPrivacy = useNeuroneStore((s) => s.setShowPrivacy);
  const { t } = useTranslation('neurone');

  if (!showPrivacy) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
      onClick={() => setShowPrivacy(false)}
    >
      <div
        className="bg-bg-primary border border-border-default rounded shadow-lg w-full max-w-lg max-h-[80vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border-default">
          <div className="flex items-center gap-2">
            <Shield size={16} className="text-text-secondary" />
            <h2 className="text-sm font-semibold">{t('privacy_title')}</h2>
          </div>
          <button
            onClick={() => setShowPrivacy(false)}
            className="text-text-tertiary hover:text-text-secondary"
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 min-h-0 space-y-5">
          {/* Intro */}
          <p className="text-xs text-text-secondary">
            {t('privacy_intro')}
          </p>

          {/* Local mode */}
          <div>
            <h3 className="text-sm font-semibold mb-2">{t('privacy_local_title')}</h3>
            <div className="space-y-1.5">
              {(['privacy_local_1', 'privacy_local_2', 'privacy_local_3', 'privacy_local_4'] as const).map((key) => (
                <div key={key} className="flex items-start gap-2">
                  <Check size={14} className="text-success shrink-0 mt-0.5" />
                  <p className="text-xs text-text-primary">{t(key)}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Cloud mode */}
          <div>
            <h3 className="text-sm font-semibold mb-2">{t('privacy_cloud_title')}</h3>
            <div className="flex items-start gap-2 mb-3 p-2 bg-bg-tertiary border border-border-default rounded">
              <AlertTriangle size={14} className="text-warning shrink-0 mt-0.5" />
              <p className="text-xs text-text-secondary">{t('privacy_cloud_warning')}</p>
            </div>
            <p className="text-xs text-text-secondary font-semibold mb-1.5">{t('privacy_cloud_check')}</p>
            <div className="space-y-1.5 mb-3">
              {(['privacy_check_1', 'privacy_check_2', 'privacy_check_3'] as const).map((key) => (
                <div key={key} className="flex items-start gap-2">
                  <div className="w-3.5 h-3.5 border border-border-default rounded-sm shrink-0 mt-0.5" />
                  <p className="text-xs text-text-primary">{t(key)}</p>
                </div>
              ))}
            </div>
            {/* Privacy policy links (public providers; a locked build has its host's own) */}
            {!PROVIDERS_LOCKED && (
            <div className="space-y-1">
              <a
                href="https://openai.com/enterprise-privacy"
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1.5 text-xs text-accent hover:underline"
              >
                <ExternalLink size={12} />
                OpenAI — Enterprise Privacy
              </a>
              <a
                href="https://www.anthropic.com/legal/privacy"
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1.5 text-xs text-accent hover:underline"
              >
                <ExternalLink size={12} />
                Anthropic — Privacy Policy
              </a>
            </div>
            )}
          </div>

          {/* No telemetry */}
          <div className="border-t border-border-default pt-4">
            <p className="text-xs text-text-secondary font-semibold">
              {t('privacy_no_telemetry')}
            </p>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end px-4 py-2 border-t border-border-default">
          <button
            onClick={() => setShowPrivacy(false)}
            className="px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary border border-border-default rounded"
          >
            {t('close')}
          </button>
        </div>
      </div>
    </div>
  );
}
