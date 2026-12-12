import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.dextor.mail',
  appName: 'Dexter Mail',
  webDir: 'dist',
  android: { allowMixedContent: false },
  plugins: {
    // Routes fetch() through native HTTP so AI provider APIs work without CORS issues.
    CapacitorHttp: { enabled: true },
  },
};

export default config;
