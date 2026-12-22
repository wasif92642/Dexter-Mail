import { Capacitor } from '@capacitor/core';

/** Bridge injected by the Electron preload script (desktop/preload.cjs). */
export interface DesktopBridge {
  invoke(method: string, args?: unknown): Promise<any>;
  on(event: string, cb: (data: any) => void): () => void;
  confirm(message: string): boolean;
  alert(message: string): void;
}

declare global {
  interface Window { dexterDesktop?: DesktopBridge }
}

export const isNative = Capacitor.isNativePlatform();
export const desktop: DesktopBridge | undefined = typeof window !== 'undefined' ? window.dexterDesktop : undefined;
/** Plain browser (npm run dev / demo with sample data), neither Android nor Electron. */
export const isWeb = !isNative && !desktop;
const params = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();
const coarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
/**
 * Desktop behaviour (three-pane layout, keyboard shortcuts, hover). Electron always; the web demo too
 * on a mouse-driven screen, unless `?mobile` forces the phone layout for previewing the Android UI.
 */
export const isDesktop = !!desktop || (isWeb && !params.has('mobile') && (params.has('desktop') || !coarse));
/** "phone" or "computer", for text shown to the user. */
export const device = isDesktop ? 'computer' : 'phone';
