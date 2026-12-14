import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { createDesktopMail } from './desktopBridge';
import { mailMock } from './mailMock';
import { desktop, isDesktop, isNative } from './platform';

export { isDesktop, isNative };

export type Security = 'ssl' | 'starttls' | 'none';

export interface Account {
  id: string;
  label?: string; // account name shown inside the app (e.g. "Work")
  name: string; // sender name recipients see in From:
  email: string;
  color: string;
  imapHost: string;
  imapPort: number;
  imapSecurity: Security;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: Security;
  username: string;
  password?: string; // only sent to native when saving; never returned
  signature?: string;
  notify: boolean;
}

export type FolderRole = 'inbox' | 'sent' | 'drafts' | 'trash' | 'junk' | 'archive' | 'all' | 'flagged' | 'other';

export interface Folder {
  fullName: string;
  name: string;
  role: FolderRole;
  unread: number;
  total: number;
  depth: number;
  selectable: boolean;
  special?: boolean; // marked by the server as the folder for its role
}

export interface Address { name?: string; email: string }

export interface MessageHeader {
  uid: number;
  subject: string;
  from: Address[];
  to: Address[];
  cc: Address[];
  date: number; // epoch ms
  seen: boolean;
  flagged: boolean;
  answered: boolean;
  hasAttachments: boolean;
  preview?: string;
  messageId?: string;
  bulk?: boolean; // has List-Unsubscribe / Precedence: bulk
}

export interface Attachment { index: number; name: string; mime: string; size: number }

export interface MessageBody extends MessageHeader {
  html?: string;
  text?: string;
  attachments: Attachment[];
  references?: string;
  replyTo: Address[];
  unsubscribe?: string; // raw List-Unsubscribe header
  unsubscribePost?: string; // List-Unsubscribe-Post header (RFC 8058 one-click)
  ics?: string; // calendar invite (text/calendar)
}

export interface SnoozeRec { id: string; accountId: string; messageId: string; subject: string; from: Address[]; until: number }
export interface Followup { id: string; accountId: string; messageId: string; to: string; subject: string; at: number }
export interface AttachmentItem { uid: number; index: number; folder: string; name: string; mime: string; size: number; subject: string; from: Address[]; date: number }
export interface AttachmentData { name: string; mime: string; size: number; text?: string; base64?: string }
export interface AgendaEvent { id: number; title: string; begin: number; end: number; allDay: boolean; location: string; color: string; calendar: string }
export interface SharedContent { to?: string; cc?: string; subject?: string; text?: string; files?: { name: string; mime: string; size: number; base64: string }[] }
export interface CheckResult { ok: boolean; count?: number; error?: string }
export interface NotifyStatus {
  permission: boolean; enabled: boolean; channelImportance: number; batteryUnrestricted: boolean;
  manufacturer: string; sdk: number; realtime: boolean; syncEnabled: boolean;
  checks: Record<string, { at: number; count: number; error?: string }>;
}
export interface Insets { top?: number; bottom?: number; left?: number; right?: number; keyboard?: boolean }
export interface LaunchInfo { accountId?: string; folder?: string; uid?: number; screen?: string; share?: boolean }

export interface ScheduledMail { id: string; at: number; to: string; subject: string; accountId: string }

export interface OutgoingAttachment { name: string; mime: string; base64: string }

export interface OutgoingMessage {
  accountId: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  html: string;
  text: string;
  inReplyTo?: string;
  references?: string;
  attachments?: OutgoingAttachment[];
  /** Re-attach the attachments of this original message (used when forwarding). */
  forwardOf?: { folder: string; uid: number };
  /** iCalendar payload (meeting replies) */
  ics?: string;
}

export interface SyncSettings { enabled: boolean; intervalMinutes: number; realtime: boolean }

export interface MailPluginApi {
  saveAccount(o: { account: Account; test: boolean }): Promise<{ id: string }>;
  testAccount(o: { account: Account }): Promise<{ imap: string; smtp: string }>;
  listAccounts(): Promise<{ accounts: Account[] }>;
  deleteAccount(o: { id: string }): Promise<void>;
  listFolders(o: { accountId: string }): Promise<{ folders: Folder[] }>;
  listMessages(o: { accountId: string; folder: string; offset: number; limit: number }): Promise<{ messages: MessageHeader[]; total: number }>;
  search(o: { accountId: string; folder: string; query: string; limit: number }): Promise<{ messages: MessageHeader[] }>;
  getMessage(o: { accountId: string; folder: string; uid: number; peek?: boolean }): Promise<MessageBody>;
  openAttachment(o: { accountId: string; folder: string; uid: number; index: number }): Promise<void>;
  setFlags(o: { accountId: string; folder: string; uids: number[]; seen?: boolean; flagged?: boolean }): Promise<void>;
  moveMessages(o: { accountId: string; folder: string; uids: number[]; target: string }): Promise<void>;
  deleteMessages(o: { accountId: string; folder: string; uids: number[] }): Promise<void>;
  send(o: OutgoingMessage): Promise<{ messageId?: string }>;
  saveDraft(o: OutgoingMessage): Promise<void>;
  createFolder(o: { accountId: string; name: string }): Promise<void>;
  markAllRead(o: { accountId: string; folder: string }): Promise<{ count: number }>;
  scheduleSend(o: { message: OutgoingMessage; at: number }): Promise<{ id: string }>;
  listScheduled(): Promise<{ items: ScheduledMail[] }>;
  cancelScheduled(o: { id: string }): Promise<{ message: OutgoingMessage | null }>;
  setSyncSettings(o: SyncSettings): Promise<void>;
  getSyncSettings(): Promise<SyncSettings>;
  syncNow(): Promise<void>;
  requestNotificationPermission(): Promise<{ granted: boolean }>;
  secureSet(o: { key: string; value: string }): Promise<void>;
  secureGet(o: { key: string }): Promise<{ value: string | null }>;
  getLaunchMessage(): Promise<LaunchInfo>;
  // productivity
  getAttachmentData(o: { accountId: string; folder: string; uid: number; index: number }): Promise<AttachmentData>;
  listAttachments(o: { accountId: string; folder: string; limit: number }): Promise<{ items: AttachmentItem[] }>;
  deleteFromSender(o: { accountId: string; folder: string; email: string }): Promise<{ count: number }>;
  snooze(o: { accountId: string; folder: string; uid: number; until: number }): Promise<SnoozeRec>;
  listSnoozed(): Promise<{ items: SnoozeRec[] }>;
  unsnooze(o: { id: string }): Promise<void>;
  scheduleFollowup(o: { accountId: string; messageId: string; to: string; subject: string; at: number }): Promise<{ id: string }>;
  listFollowups(): Promise<{ items: Followup[] }>;
  cancelFollowup(o: { id: string }): Promise<void>;
  scheduleReminder(o: { id: string; at: number }): Promise<void>;
  cancelReminder(o: { id: string }): Promise<void>;
  setBriefing(o: { enabled: boolean; hour: number; minute: number }): Promise<void>;
  getBriefing(): Promise<{ enabled: boolean; hour: number; minute: number }>;
  addToCalendar(o: { title?: string; start?: number; end?: number; allDay?: boolean; location?: string; description?: string }): Promise<void>;
  openCalendarEvent(o: { id: number; begin: number; end: number }): Promise<void>;
  getAgenda(o: { from?: number; to?: number; ask?: boolean }): Promise<{ events: AgendaEvent[]; granted: boolean }>;
  dictate(o: { prompt?: string; language?: string }): Promise<{ text: string }>;
  authenticate(o: { reason?: string }): Promise<{ ok: boolean; available: boolean; error?: string }>;
  getSharedContent(): Promise<SharedContent>;
  shareFile(o: { name: string; text: string; mime?: string }): Promise<void>;
  // setup transfer: passwords are added and removed by the native side, never handed to the UI
  sealConfig(o: { passphrase: string; payload: string }): Promise<{ data: string }>;
  openConfig(o: { passphrase: string; data: string }): Promise<{ payload: string; accounts: { added: number; updated: number }; idMap: Record<string, string> }>;
  // notifications & system
  checkNow(): Promise<{ results: Record<string, CheckResult> }>;
  notificationStatus(): Promise<NotifyStatus>;
  testNotification(): Promise<{ posted: boolean }>;
  openNotificationSettings(o?: { channel?: string }): Promise<void>;
  requestBatteryExemption(): Promise<void>;
  openAutostartSettings(): Promise<{ opened: boolean }>;
  getInsets(): Promise<Insets>;
  setSystemBars(o: { dark: boolean }): Promise<void>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  addListener(event: 'openMessage' | 'share' | 'newMail', cb: (d: any) => void): Promise<PluginListenerHandle>;
}

export const Mail: MailPluginApi = isNative ? registerPlugin<MailPluginApi>('Mail') : desktop ? createDesktopMail(desktop) : mailMock;

export const accountLabel = (a?: Account) => (a ? a.label || a.name || a.email : '');

export function fmtAddr(a?: Address): string {
  if (!a) return '';
  return a.name ? a.name : a.email;
}

export function fmtAddrFull(a: Address): string {
  return a.name ? `${a.name} <${a.email}>` : a.email;
}
