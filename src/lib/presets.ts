import type { Security } from './mail';

export interface ServerPreset {
  id: string;
  label: string;
  domains: string[];
  imap: [string, number, Security];
  smtp: [string, number, Security];
  note?: string;
}

export const PRESETS: ServerPreset[] = [
  { id: 'gmail', label: 'Gmail / Google Workspace', domains: ['gmail.com', 'googlemail.com'],
    imap: ['imap.gmail.com', 993, 'ssl'], smtp: ['smtp.gmail.com', 465, 'ssl'],
    note: 'Turn on 2-Step Verification, then create an App Password at myaccount.google.com/apppasswords and use it as the password.' },
  { id: 'outlook', label: 'Outlook / Hotmail / Microsoft 365', domains: ['outlook.com', 'hotmail.com', 'live.com', 'msn.com'],
    imap: ['outlook.office365.com', 993, 'ssl'], smtp: ['smtp.office365.com', 587, 'starttls'],
    note: 'Microsoft may require IMAP to be enabled and an app password. Some Microsoft 365 tenants block password login entirely.' },
  { id: 'yahoo', label: 'Yahoo Mail', domains: ['yahoo.com', 'ymail.com'],
    imap: ['imap.mail.yahoo.com', 993, 'ssl'], smtp: ['smtp.mail.yahoo.com', 465, 'ssl'],
    note: 'Generate an app password in Yahoo Account Security.' },
  { id: 'icloud', label: 'iCloud Mail', domains: ['icloud.com', 'me.com', 'mac.com'],
    imap: ['imap.mail.me.com', 993, 'ssl'], smtp: ['smtp.mail.me.com', 587, 'starttls'],
    note: 'Use an app-specific password from appleid.apple.com. Username is your full iCloud address.' },
  { id: 'zoho', label: 'Zoho Mail', domains: ['zoho.com', 'zohomail.com'],
    imap: ['imap.zoho.com', 993, 'ssl'], smtp: ['smtp.zoho.com', 465, 'ssl'] },
  { id: 'aol', label: 'AOL Mail', domains: ['aol.com'],
    imap: ['imap.aol.com', 993, 'ssl'], smtp: ['smtp.aol.com', 465, 'ssl'] },
  { id: 'gmx', label: 'GMX', domains: ['gmx.com', 'gmx.net', 'gmx.de'],
    imap: ['imap.gmx.com', 993, 'ssl'], smtp: ['mail.gmx.com', 587, 'starttls'] },
  { id: 'yandex', label: 'Yandex', domains: ['yandex.com', 'yandex.ru'],
    imap: ['imap.yandex.com', 993, 'ssl'], smtp: ['smtp.yandex.com', 465, 'ssl'] },
  { id: 'proton', label: 'Proton Mail (Bridge)', domains: ['proton.me', 'protonmail.com'],
    imap: ['127.0.0.1', 1143, 'starttls'], smtp: ['127.0.0.1', 1025, 'starttls'],
    note: 'Proton requires the Proton Mail Bridge, which is not available on Android.' },
];

export function presetForEmail(email: string): ServerPreset | undefined {
  const domain = email.split('@')[1]?.toLowerCase().trim();
  return domain ? PRESETS.find((p) => p.domains.includes(domain)) : undefined;
}

/** Best-guess servers for custom domains (cPanel / hosting style). */
export function guessServers(email: string) {
  const domain = email.split('@')[1]?.toLowerCase().trim() || '';
  return { imap: [`mail.${domain}`, 993, 'ssl'] as [string, number, Security], smtp: [`mail.${domain}`, 465, 'ssl'] as [string, number, Security] };
}

export const ACCOUNT_COLORS = ['#6366f1', '#ec4899', '#14b8a6', '#f59e0b', '#ef4444', '#22c55e', '#0ea5e9', '#a855f7'];
