import { X, Brain, MessageSquare, Scan, Zap, FileText, GitCompareArrows, Shield, ExternalLink } from 'lucide-react';
import { useTranslation } from '../hooks/useTranslation.ts';
import { useNeuroneStore } from '../stores/neuroneStore.ts';
import logoUrl from '../../media/OneNeurone-256.png';

const VERSION = __ON_VERSION__;

const FEATURES = [
  { key: 'about_feat_dialogue', icon: MessageSquare },
  { key: 'about_feat_extraction', icon: Scan },
  { key: 'about_feat_impulses', icon: Zap },
  { key: 'about_feat_reports', icon: FileText },
  { key: 'about_feat_cross', icon: GitCompareArrows },
] as const;

export function AboutModal() {
  const showAbout = useNeuroneStore((s) => s.showAbout);
  const setShowAbout = useNeuroneStore((s) => s.setShowAbout);
  const setShowPrivacy = useNeuroneStore((s) => s.setShowPrivacy);
  const { t } = useTranslation('neurone');

  if (!showAbout) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
      onClick={() => setShowAbout(false)}
    >
      <div
        className="bg-bg-primary border border-border-default rounded shadow-lg w-full max-w-md max-h-[80vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border-default">
          <div className="flex items-center gap-2">
            <Brain size={16} className="text-text-secondary" />
            <h2 className="text-sm font-semibold">{t('about_title')}</h2>
          </div>
          <button
            onClick={() => setShowAbout(false)}
            className="text-text-tertiary hover:text-text-secondary"
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 min-h-0">
          {/* Logo + name + tagline */}
          <div className="flex flex-col items-center text-center mb-6">
            <img
              src={logoUrl}
              alt="OneNeurone"
              width={256}
              height={256}
              className="mb-4"
            />
            <h3 className="text-base font-semibold">OneNeurone</h3>
            <p className="text-xs text-text-tertiary mt-1">v{VERSION}</p>
            <p className="text-sm text-text-secondary mt-2">{t('banner_tagline')}</p>
          </div>

          {/* Description */}
          <p className="text-xs text-text-secondary mb-2 text-center">
            {t('about_description')}
          </p>
          <p className="text-xs text-center mb-4">
            <a
              href="https://oneneurone.com"
              target="_blank"
              rel="noopener noreferrer"
              className="text-accent hover:underline inline-flex items-center gap-1"
            >
              {t('about_website')}
              <ExternalLink size={11} />
            </a>
          </p>

          {/* Features */}
          <div className="border-t border-border-default pt-4">
            <h4 className="text-xs font-semibold text-text-secondary mb-3">{t('about_features')}</h4>
            <div className="space-y-2">
              {FEATURES.map(({ key, icon: Icon }) => (
                <div key={key} className="flex items-start gap-2">
                  <Icon size={14} className="text-text-tertiary shrink-0 mt-0.5" />
                  <div>
                    <p className="text-xs text-text-primary">{t(key)}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* License info */}
          <div className="border-t border-border-default mt-4 pt-4 space-y-1">
            <div className="flex items-center justify-between text-xs text-text-tertiary">
              <span>{t('license')}</span>
              <span>EUPL-1.2</span>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-4 py-2 border-t border-border-default">
          <button
            onClick={() => {
              setShowAbout(false);
              setShowPrivacy(true);
            }}
            className="inline-flex items-center gap-1.5 text-xs text-text-tertiary hover:text-text-secondary"
          >
            <Shield size={14} />
            {t('privacy_about_link')}
          </button>
          <button
            onClick={() => setShowAbout(false)}
            className="px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary border border-border-default rounded"
          >
            {t('close')}
          </button>
        </div>
      </div>
    </div>
  );
}
