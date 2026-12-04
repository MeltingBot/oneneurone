// ─── useTranslation hook (bridge-aware) ──────────────────────
//
// Replaces react-i18next's useTranslation for external plugin mode.
//
// Problem: when bundled as a standalone plugin, react-i18next is a
// separate instance from ZN's. The bundles registered via
// api.i18n.addResourceBundle() go to ZN's i18next instance, but
// react-i18next's useTranslation() reads from the bundled instance
// (empty). This hook reads directly from the host's i18n instance.
//
// In workspace mode this also works because hostAPI.i18n is the
// same singleton as ZN's i18n.

import { useState, useEffect, useMemo } from 'react';
import { getHostAPI } from '../hostAPI.ts';

export function useTranslation(ns: string = 'neurone') {
  const i18n = getHostAPI().i18n;
  const [lang, setLang] = useState(i18n.language);

  useEffect(() => {
    const onChanged = (lng: string) => setLang(lng);
    i18n.on('languageChanged', onChanged);
    return () => { i18n.off('languageChanged', onChanged); };
  }, [i18n]);

  // Rebuild t when language changes — getFixedT(null, ns) binds the
  // current language at creation time, so we need a fresh function.
  const t = useMemo(() => i18n.getFixedT(null, ns), [i18n, ns, lang]);

  return { t, i18n };
}
