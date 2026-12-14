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
export const isDesktop = !!desktop;
/** "phone" or "computer", for text shown to the user. */
export const device = isDesktop ? 'computer' : 'phone';
