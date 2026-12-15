import { useEffect, useState } from 'react';
import { loadAiConfig, onAiConfig, peekAiConfig, type AiConfig } from './ai';

/** The AI settings, kept current while the component is on screen. */
export function useAiConfig(): AiConfig | null {
  const [cfg, setCfg] = useState<AiConfig | null>(peekAiConfig);
  useEffect(() => {
    const off = onAiConfig(setCfg);
    loadAiConfig().then(setCfg).catch(() => {});
    return off;
  }, []);
  return cfg;
}
