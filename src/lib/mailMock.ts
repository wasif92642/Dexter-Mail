import { openInBrowser, sealInBrowser } from './mailMockVault';
import { isWeb } from './platform';
// In-browser demo backend with realistic sample data, so the UI can be developed and demoed with `npm run dev`
// without a phone or a real mailbox. All names, companies and addresses are fictitious (.example domains).
import type {
  Account, Address, Attachment, Folder, Followup, MailPluginApi, MessageBody, MessageHeader, OutgoingMessage, ScheduledMail, SnoozeRec, SyncSettings,
} from './mail';

const store = new Map<string, string>();
const ME = { sales: 'alex.morgan@northwind.example', support: 'support@northwind.example', personal: 'alex@mailbox.example' };

let accounts: Account[] = [
  { id: 'sales', label: 'Northwind Sales', name: 'Alex Morgan', email: ME.sales, color: '#6366f1' },
  { id: 'support', label: 'Northwind Support', name: 'Northwind Support', email: ME.support, color: '#14b8a6' },
  { id: 'personal', label: 'Personal', name: 'Alex Morgan', email: ME.personal, color: '#ec4899' },
].map((a) => ({
  ...a, imapHost: 'imap.example.com', imapPort: 993, imapSecurity: 'ssl' as const, smtpHost: 'smtp.example.com', smtpPort: 465, smtpSecurity: 'ssl' as const,
  username: a.email, notify: true, signature: `Best regards,\n${a.name}`,
}));
const scheduled: (ScheduledMail & { message: OutgoingMessage })[] = [];
const snoozed: SnoozeRec[] = [];
const followups: Followup[] = [];
let briefing = { enabled: true, hour: 8, minute: 0 };
let sync: SyncSettings = { enabled: true, intervalMinutes: 15, realtime: false };

// ---------------- Folders (deliberately long nested names, as on real company servers) ----------------

const f = (fullName: string, role: Folder['role'] = 'other', total = 0): Folder => {
  const parts = fullName.split('/');
  return { fullName, name: parts[parts.length - 1] === 'INBOX' ? 'Inbox' : parts[parts.length - 1], role, unread: 0, total, depth: parts.length - 1, selectable: true };
};
const std = () => [f('INBOX', 'inbox'), f('Drafts', 'drafts', 2), f('Sent', 'sent', 140), f('Archive', 'archive', 2210), f('Junk', 'junk', 9), f('Trash', 'trash', 31)];
const folders: Record<string, Folder[]> = {
  sales: [
    ...std(),
    f('INBOX/Client Projects', 'other', 64),
    f('INBOX/Client Projects/Harborview Logistics – Fleet Platform Rollout', 'other', 38),
    f('INBOX/Client Projects/Alpine Retail POS Integration Phase 2', 'other', 21),
    f('INBOX/Licensing & Renewals 2027', 'other', 17),
    f('INBOX/Vendor Invoices & Purchase Orders', 'other', 42),
    f('Finance', 'other', 12),
    f('Sales Pipeline', 'other', 0),
    f('Sales Pipeline/Enterprise Deals – Middle East & APAC', 'other', 26),
  ],
  support: [...std(), f('INBOX/Escalations – Tier 2 Engineering', 'other', 14), f('INBOX/Feature Requests & Product Feedback', 'other', 55)],
  personal: [...std(), f('Travel', 'other', 8), f('Bills & Statements', 'other', 30)],
};

// ---------------- Messages ----------------

interface Spec {
  from: [string, string]; subject: string; preview: string; h: number; seen?: boolean; flagged?: boolean; answered?: boolean;
  bulk?: boolean; att?: [string, string, number][]; replyTo?: string; cc?: string[]; body?: string; ics?: boolean; folder?: string; to?: string;
}
type MockMsg = MessageHeader & { accountId: string; folder: string; body: string; replyTo: Address[]; attachments: Attachment[]; ics?: string; unsubscribe?: string };

const SPECS: Record<string, Spec[]> = {
  sales: [
    { from: ['Priya Nair', 'priya.nair@harborview-logistics.example'], subject: 'URGENT: Fleet tracking dashboard down since 09:40', h: 0.4,
      preview: 'Our dispatch team cannot see live vehicle positions. Can you escalate to your on-call engineer ASAP? This is blocking 120 drivers.',
      body: '<p>Hi Alex,</p><p>Since 09:40 our dispatch team cannot see live vehicle positions on the fleet dashboard. This is blocking 120 drivers on today’s routes.</p><p>Can you escalate to your on-call engineer <b>ASAP</b> and send me an ETA I can share with operations?</p><p>Priya Nair<br>Head of Operations, Harborview Logistics</p>' },
    { from: ['Aisha Rahman', 'aisha.rahman@northwind.example'], subject: 'Q1 pipeline review – need your numbers by EOD', h: 1.2,
      preview: 'Leadership meets tomorrow at 9. Please update the forecast sheet with your enterprise deals and confidence levels.',
      body: '<p>Alex,</p><p>Leadership meets tomorrow at 9:00. Please update the forecast sheet with your enterprise deals, expected close dates and confidence levels <b>by end of day</b>.</p><p>Thanks,<br>Aisha</p>' },
    { from: ['Omar Siddiqui', 'omar@gulfstar-trading.example'], subject: 'Request for quotation – 250 seat licences + onboarding', h: 2,
      preview: 'We are evaluating vendors for Q1. Could you send pricing for 250 seats on the annual plan, including onboarding and SSO?', att: [['RFQ-Gulfstar-2027.pdf', 'application/pdf', 284_000]],
      body: '<p>Dear Alex,</p><p>Gulfstar Trading is evaluating vendors for Q1. Could you share a quotation for <b>250 seats</b> on the annual plan, including onboarding, SSO and priority support?</p><p>Our RFQ is attached; responses are due 10 January.</p><p>Regards,<br>Omar Siddiqui<br>Procurement Manager</p>' },
    { from: ['Northwind Licence Portal', 'noreply@licensing.northwind.example'], subject: '[Nova] Licence expiring 2027-01-15 — Harborview Logistics', h: 3,
      preview: 'The Nova Enterprise licence for Harborview Logistics expires in 24 days. Renew now to avoid service interruption.' },
    { from: ['Daniel Reyes (CEO)', 'd.reyes.ceo@freemail.example'], subject: 'Urgent wire transfer – keep this confidential', h: 3.5, replyTo: 'finance.dept@payments-desk.example',
      preview: 'I need you to process a wire transfer to a new supplier today. Keep this confidential until the deal is announced. Reply with your availability.',
      body: '<p>Alex,</p><p>I’m in meetings all day. I need you to process a <b>wire transfer</b> of $48,500 to a new supplier today. Please keep this confidential until the deal is announced.</p><p>Reply to confirm and I’ll send the bank details.</p><p>Daniel<br><i>Sent from my phone</i></p>' },
    { from: ['Sameer Khan', 'sameer.khan@northwind.example'], subject: 'Fw: Invitation: Discovery & Demo @ Wed 10:00 – 11:00', h: 4.5, ics: true, att: [['Discovery-agenda.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 48_000]],
      preview: 'Forwarding the invite from Verde Energy. They want to see the dispatch module and the API. Can you lead the demo?' },
    { from: ['Microsoft 365 Security', 'security@micros0ft-support.example'], subject: 'Action required: verify your mailbox password', h: 6,
      preview: 'Unusual sign-in activity was detected. Your mailbox will be suspended in 24 hours unless you verify your account.',
      body: '<p>Unusual sign-in activity was detected on your account.</p><p>Your mailbox will be <b>suspended in 24 hours</b> unless you verify your account.</p><p><a href="https://micros0ft-support.example/verify">Verify now</a></p>' },
    { from: ['Platform Monitoring', 'alerts@monitor.northwind.example'], subject: 'Platform Monitoring | 3 checks completed | 22/12', h: 7, seen: true,
      preview: 'All scheduled health checks completed. API p95 latency 182 ms. No incidents.' },
    { from: ['Accounts Payable', 'ap@brightline-supplies.example'], subject: 'Invoice INV-20931 – payment due 30 Dec', h: 9, att: [['INV-20931.pdf', 'application/pdf', 96_000]],
      preview: 'Please find attached invoice INV-20931 for December hardware. Payment is due by 30 December.' },
    { from: ['Build Pipeline', 'ci@builds.northwind.example'], subject: 'Deploy to staging succeeded – release 4.12.0', h: 10, seen: true,
      preview: 'Release 4.12.0 was deployed to staging in 6m 12s. 1,284 tests passed.' },
    { from: ['SaaS Weekly', 'news@saasweekly.example'], subject: 'This week: AI agents in customer support', h: 12, seen: true, bulk: true,
      preview: 'How three companies cut first-response time by 60% with AI triage, plus pricing benchmarks for 2027.' },
    { from: ['CloudConf 2027', 'offers@cloudconf.example'], subject: 'Last chance: 40% off early-bird tickets', h: 20, bulk: true,
      preview: 'Early-bird pricing ends Friday. Save 40% on your pass and get the workshop bundle free.' },
    { from: ['Paygate Billing', 'billing@paygate.example'], subject: 'Payment received – $12,400.00 from Alpine Retail', h: 26, seen: true,
      preview: 'A payment of $12,400.00 was received for invoice NW-2291. Funds will settle in 2 business days.' },
    { from: ['Lena Fischer', 'lena.fischer@alpine-retail.example'], subject: 'Re: Proposal for POS integration – next steps', h: 29, seen: true,
      preview: 'Thanks for the proposal. Two questions before we sign: can phase 2 start in February, and is on-site training included?', cc: ['m.weber@alpine-retail.example'] },
    { from: ['Mark Ellis', 'mark.ellis@harborview-logistics.example'], subject: 'Signed MSA and SOW attached', h: 31, seen: true, answered: true, att: [['MSA-signed.pdf', 'application/pdf', 512_000], ['SOW-Phase1.pdf', 'application/pdf', 230_000]],
      preview: 'Please find the countersigned MSA and SOW for phase 1 attached. Looking forward to kick-off.' },
    { from: ['Tomás García', 'tomas@verde-energy.example'], subject: 'Thanks for the demo yesterday!', h: 40, seen: true, answered: true,
      preview: 'The team loved the route optimisation module. We will come back with a list of integration questions next week.' },
    { from: ['People Team', 'people@northwind.example'], subject: 'Holiday schedule & office closure', h: 47, seen: true,
      preview: 'The office will be closed from 25 December to 1 January. Support rota is in the attached sheet.' },
    { from: ['Kenji Watanabe', 'kenji@sakura-foods.example'], subject: 'Pricing for the annual plan?', h: 52, seen: true,
      preview: 'Hello Alex, we are 80 users across 3 sites. Could you share annual pricing and whether you offer a pilot?' },
    { from: ['ProLink', 'notifications@prolink.example'], subject: 'You appeared in 14 searches this week', h: 60, seen: true, bulk: true,
      preview: 'See who is looking at your profile and grow your network.' },
    { from: ['Rachel Ong', 'rachel.ong@pacific-telecom.example'], subject: 'Renewal discussion – contract ends in March', h: 75, seen: true,
      preview: 'Our contract with Northwind ends in March. Can we schedule a renewal call and review the usage report?' },
    { from: ['Accounts Payable', 'ap@brightline-supplies.example'], subject: 'Remittance advice – PO 7781', h: 96, seen: true,
      preview: 'Payment for PO 7781 has been made. Please confirm receipt.' },
    { from: ['Vendor Desk', 'orders@officehub.example'], subject: 'Your order #55120 has shipped', h: 110, seen: true,
      preview: 'Your order of 12 monitors has shipped and will arrive Thursday.' },
    { from: ['Aisha Rahman', 'aisha.rahman@northwind.example'], subject: 'Great work on the Harborview close', h: 130, seen: true, answered: true,
      preview: 'Just wanted to say thank you. Harborview is now our largest account in the region.' },
    { from: ['SaaS Weekly', 'news@saasweekly.example'], subject: 'The 2027 B2B pricing report', h: 150, seen: true, bulk: true,
      preview: 'Seat-based pricing is declining; usage-based models now account for 38% of new contracts.' },
    // Other folders
    { folder: 'INBOX/Client Projects/Harborview Logistics – Fleet Platform Rollout', from: ['Priya Nair', 'priya.nair@harborview-logistics.example'], subject: 'Go-live checklist v3', h: 54, seen: true,
      preview: 'Updated checklist with driver training dates and the cut-over plan.' },
    { folder: 'INBOX/Licensing & Renewals 2027', from: ['Northwind Licence Portal', 'noreply@licensing.northwind.example'], subject: '[Nova] 80% of voice minutes used — Pacific Telecom', h: 30,
      preview: 'Pacific Telecom has used 80% of the voice minutes in its plan.' },
    { folder: 'Sent', from: ['Alex Morgan', ME.sales], to: 'priya.nair@harborview-logistics.example', subject: 'Re: Go-live checklist v3', h: 50, seen: true,
      preview: 'Looks good. I have added the support rota for the first two weeks.' },
  ],
  support: [
    { from: ['Hannah Lee', 'hannah.lee@brightline-supplies.example'], subject: 'Cannot log in after password reset', h: 0.8,
      preview: 'I reset my password this morning and now get “invalid session” on every login. Our whole warehouse team is locked out.' },
    { from: ['Northwind Licence Portal', 'noreply@licensing.northwind.example'], subject: '[Nova] 80% voice minutes — Pacific Telecom', h: 2.5,
      preview: 'Pacific Telecom has used 80% of the voice minutes in its plan. Consider an upgrade before service is limited.' },
    { from: ['Carlos Mendes', 'carlos@verde-energy.example'], subject: 'Billing question on invoice NW-4411', h: 5,
      preview: 'We were charged for 60 seats but only have 52 active users. Can you check and issue a credit note?' },
    { from: ['Helpdesk', 'tickets@helpdesk.northwind.example'], subject: 'New ticket #4821 created: API rate limits', h: 8, seen: true,
      preview: 'A new ticket was created by Sakura Foods: “We hit API rate limits during the nightly sync.”' },
    { from: ['Sophie Martin', 'sophie.martin@alpine-retail.example'], subject: 'Data export failing with error 500', h: 33, seen: true,
      preview: 'Every CSV export over 10,000 rows fails with error 500 since Monday. We need this for month-end closing.' },
    { from: ['Ivan Petrov', 'ivan@orbit-media.example'], subject: 'Feature request: export to Excel with formatting', h: 70, seen: true,
      preview: 'It would save our analysts hours if exports kept column formatting and filters.' },
    { from: ['IT Helpdesk', 'it-helpdesk@northwlnd.example'], subject: 'Your password expires today – keep it active', h: 12,
      preview: 'Your password expires today. Click to keep your current password and avoid losing access.' },
    { from: ['Status Page', 'status@statuspage.example'], subject: 'Resolved: elevated API error rates (EU-West)', h: 26, seen: true,
      preview: 'The incident affecting EU-West has been resolved. Root cause: a misconfigured load balancer.' },
  ],
  personal: [
    { from: ['Mum', 'mum.morgan@mailbox.example'], subject: 'Dinner on Sunday?', h: 5, preview: 'Your aunt is visiting, can you come for dinner on Sunday around 7?' },
    { from: ['SkyHigh Airways', 'itinerary@skyhigh.example'], subject: 'Your trip to Lisbon – booking ABC123', h: 22, seen: true, att: [['E-ticket.pdf', 'application/pdf', 120_000]],
      preview: 'Your flight departs 14 January at 07:55. Online check-in opens 24 hours before departure.' },
    { from: ['City Bank', 'statements@citybank.example'], subject: 'Your December statement is ready', h: 48, seen: true, preview: 'Your monthly statement is now available in online banking.' },
    { from: ['Running Club', 'hello@runclub.example'], subject: 'New Year 10K – registration open', h: 90, seen: true, bulk: true, preview: 'Start 2027 strong. Early registration closes Friday.' },
  ],
};

const ICS = (start: number) => {
  const d = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  return `BEGIN:VCALENDAR\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:demo-discovery@northwind.example\r\nSUMMARY:Discovery & Demo – Verde Energy\r\nDTSTART:${d(start)}\r\nDTEND:${d(start + 3_600_000)}\r\nLOCATION:Teams meeting\r\nORGANIZER;CN=Sameer Khan:mailto:sameer.khan@northwind.example\r\nEND:VEVENT\r\nEND:VCALENDAR`;
};

const msgs: MockMsg[] = [];
let uidSeq = 5000;
for (const [accountId, list] of Object.entries(SPECS)) {
  const me = accounts.find((a) => a.id === accountId)!;
  for (const s of list) {
    const uid = uidSeq--;
    const nextWed = new Date(); nextWed.setDate(nextWed.getDate() + ((10 - nextWed.getDay()) % 7 || 7)); nextWed.setHours(10, 0, 0, 0);
    msgs.push({
      accountId, folder: s.folder || 'INBOX', uid,
      subject: s.subject, preview: s.preview,
      from: [{ name: s.from[0], email: s.from[1] }],
      to: [{ name: me.name, email: s.to || me.email }],
      cc: (s.cc || []).map((email) => ({ email })),
      date: Date.now() - s.h * 3_600_000,
      seen: !!s.seen, flagged: !!s.flagged, answered: !!s.answered, bulk: !!s.bulk,
      hasAttachments: !!s.att?.length,
      messageId: `<demo-${uid}@${s.from[1].split('@')[1]}>`,
      replyTo: s.replyTo ? [{ email: s.replyTo }] : [],
      attachments: (s.att || []).map(([name, mime, size], index) => ({ index, name, mime, size })),
      body: s.body || `<p>Hi ${me.name.split(' ')[0]},</p><p>${s.preview}</p><p>Best,<br>${s.from[0]}</p>`,
      ics: s.ics ? ICS(nextWed.getTime()) : undefined,
      unsubscribe: s.bulk ? `<https://${s.from[1].split('@')[1]}/unsubscribe>` : undefined,
    });
  }
}
msgs.sort((a, b) => b.date - a.date);

const head = ({ body: _b, replyTo: _r, attachments: _a, ics: _i, unsubscribe: _u, accountId: _acc, folder: _f, ...h }: MockMsg): MessageHeader => h;
const inFolder = (accountId: string, folder: string) => msgs.filter((m) => m.accountId === accountId && m.folder === folder);
const find = (accountId: string, uid: number) => msgs.find((m) => m.accountId === accountId && m.uid === uid);
const wait = (ms = 200) => new Promise((r) => setTimeout(r, ms));

function folderList(accountId: string): Folder[] {
  return (folders[accountId] || []).map((fo) => {
    const mine = inFolder(accountId, fo.fullName);
    return { ...fo, unread: mine.filter((m) => !m.seen).length, total: Math.max(fo.total, mine.length) };
  });
}

// ---------------- First-run demo state: team, assignments, workflows, history ----------------

(function seedDemo() {
  if (!isWeb) return; // only the browser demo; never touch a real Android or desktop install
  if (localStorage.getItem('demoSeed') === '3') return;
  ['pins', 'wfDone', 'aiCats'].forEach((k) => localStorage.removeItem(k));
  const key = (subject: string) => msgs.find((m) => m.subject === subject);
  const set = (k: string, v: unknown) => localStorage.setItem(k, JSON.stringify(v));
  set('team', [
    { id: 'me', name: 'You', email: ME.sales, role: 'Account Executive', color: '#4f46e5' },
    { id: 'sara', name: 'Sara Ahmed', email: 'sara.ahmed@northwind.example', role: 'Solutions Engineer', color: '#0ea5e9' },
    { id: 'finance', name: 'Finance team', email: 'finance@northwind.example', role: 'Finance', color: '#f59e0b' },
    { id: 'sales', name: 'Sales team', email: 'sales@northwind.example', role: 'Sales', color: '#ec4899' },
    { id: 'it', name: 'IT support', email: 'it@northwind.example', role: 'IT', color: '#14b8a6' },
  ]);
  const asg: Record<string, unknown> = {};
  const add = (subject: string, assignee: string, status: string, note?: string) => {
    const m = key(subject); if (!m) return;
    asg[m.messageId!] = { assignee, status, notes: note ? [{ by: 'me', text: note, at: Date.now() - 1_800_000 }] : [], updated: Date.now() - 3_600_000, subject: m.subject, from: m.from[0], accountId: m.accountId, folder: m.folder, uid: m.uid, date: m.date };
  };
  add('URGENT: Fleet tracking dashboard down since 09:40', 'sara', 'open', 'On-call paged at 09:52. Sara is joining the bridge.');
  add('Cannot log in after password reset', 'it', 'open');
  add('Billing question on invoice NW-4411', 'finance', 'pending', 'Waiting for seat audit from billing.');
  add('Signed MSA and SOW attached', 'me', 'done');
  add('Data export failing with error 500', 'sara', 'open');
  set('assignments', asg);
  const now = Date.now();
  set('workflows', [
    { id: 'wf1', name: 'Escalate overdue VIP & urgent mail', description: '', enabled: true, auto: true, match: 'all', conditions: [{ field: 'priority', value: 'high' }, { field: 'waiting', value: '4' }], actions: [{ kind: 'flag' }, { kind: 'pin' }], runs: 18, lastRun: now - 7_200_000 },
    { id: 'wf2', name: 'Invoices → Finance', description: '', enabled: true, auto: false, match: 'any', conditions: [{ field: 'text', value: 'invoice, payment due, remittance' }], actions: [{ kind: 'move', value: 'Finance' }, { kind: 'task', value: 'Process invoice' }, { kind: 'assign', value: 'finance' }], runs: 42, lastRun: now - 86_400_000 },
    { id: 'wf3', name: 'Sales leads → Sales team', description: '', enabled: true, auto: false, match: 'any', conditions: [{ field: 'text', value: 'quotation, pricing, demo, rfq' }], actions: [{ kind: 'assign', value: 'sales' }, { kind: 'flag' }], runs: 11, lastRun: now - 2 * 86_400_000 },
    { id: 'wf4', name: 'Newsletter declutter', description: '', enabled: false, auto: false, match: 'any', conditions: [{ field: 'category', value: 'newsletters' }, { field: 'category', value: 'promotions' }], actions: [{ kind: 'read' }, { kind: 'archive' }], runs: 0 },
  ]);
  set('wfLog', [
    { at: now - 7_200_000, workflow: 'Escalate overdue VIP & urgent mail', count: 2, actions: 'Flag, Pin to top', auto: true },
    { at: now - 86_400_000, workflow: 'Invoices → Finance', count: 5, actions: 'Move to folder “Finance”, Create task “Process invoice”, Assign to Finance team', auto: false },
    { at: now - 2 * 86_400_000, workflow: 'Sales leads → Sales team', count: 3, actions: 'Assign to Sales team, Flag', auto: false },
  ]);
  set('savings', [
    { at: now - 7_200_000, kind: 'Workflows', minutes: 1.6 }, { at: now - 86_400_000, kind: 'Workflows', minutes: 14.5 },
    { at: now - 86_400_000, kind: 'AI reply drafts', minutes: 16 }, { at: now - 2 * 86_400_000, kind: 'Smart triage', minutes: 9 },
    { at: now - 3 * 86_400_000, kind: 'AI summaries', minutes: 22 }, { at: now - 4 * 86_400_000, kind: 'Workflows', minutes: 8.4 },
  ]);
  localStorage.setItem('mock_tasks', JSON.stringify([
    { id: 'tk1', title: 'Send Gulfstar quotation (250 seats)', due: now + 2 * 86_400_000, done: false, createdAt: now - 3_600_000, priority: 'high' },
    { id: 'tk2', title: 'Review renewal: Harborview Nova licence', due: now + 5 * 86_400_000, done: false, createdAt: now - 7_200_000 },
    { id: 'tk3', title: 'Update Q1 forecast sheet', due: now + 4 * 3_600_000, done: false, createdAt: now - 3_000_000, priority: 'high' },
  ]));
  localStorage.setItem('mock_notify_prefs', JSON.stringify({ vipOnly: false, vips: ['aisha.rahman@northwind.example', '@harborview-logistics.example'], quiet: { enabled: true, start: '22:00', end: '07:00' } }));
  localStorage.setItem('demoSeed', '3');
})();

// ---------------- API ----------------

export const mailMock: MailPluginApi = {
  async saveAccount({ account }) {
    const id = account.id || 'acc' + Date.now();
    const { password: _pw, ...rest } = account;
    accounts = accounts.filter((a) => a.id !== id).concat({ ...rest, id });
    folders[id] ??= std();
    await wait(600);
    return { id };
  },
  async testAccount() { await wait(800); return { imap: 'OK', smtp: 'OK' }; },
  async listAccounts() { return { accounts }; },
  async deleteAccount({ id }) { accounts = accounts.filter((a) => a.id !== id); },
  async listFolders({ accountId }) { await wait(); return { folders: folderList(accountId) }; },
  async listMessages({ accountId, folder, offset, limit }) {
    await wait();
    const list = inFolder(accountId, folder);
    return { messages: list.slice(offset, offset + limit).map(head), total: list.length };
  },
  async search({ accountId, folder, query }) {
    await wait();
    const q = query.toLowerCase();
    return { messages: inFolder(accountId, folder).filter((m) => `${m.subject} ${m.from[0].name} ${m.from[0].email} ${m.preview}`.toLowerCase().includes(q)).map(head) };
  },
  async getMessage({ accountId, uid, peek }) {
    await wait();
    const m = find(accountId, uid);
    if (!m) throw new Error('Message not found');
    if (!peek) m.seen = true;
    return { ...head(m), html: m.body, replyTo: m.replyTo, attachments: m.attachments, ics: m.ics, unsubscribe: m.unsubscribe } as MessageBody;
  },
  async openAttachment() { alert('In the demo, attachments are not downloaded.'); },
  async setFlags({ accountId, uids, seen, flagged }) {
    msgs.forEach((m) => { if (m.accountId === accountId && uids.includes(m.uid)) { if (seen !== undefined) m.seen = seen; if (flagged !== undefined) m.flagged = flagged; } });
  },
  async moveMessages({ accountId, uids, target }) { msgs.forEach((m) => { if (m.accountId === accountId && uids.includes(m.uid)) m.folder = target; }); },
  async deleteMessages({ accountId, folder, uids }) {
    msgs.forEach((m) => { if (m.accountId === accountId && uids.includes(m.uid)) m.folder = folder === 'Trash' ? '__gone' : 'Trash'; });
  },
  async send(o) {
    await wait(600);
    const uid = uidSeq--;
    const me = accounts.find((a) => a.id === o.accountId)!;
    msgs.unshift({ accountId: o.accountId, folder: 'Sent', uid, subject: o.subject, preview: o.text.slice(0, 140), from: [{ name: me.name, email: me.email }], to: [{ email: o.to }], cc: [],
      date: Date.now(), seen: true, flagged: false, answered: false, hasAttachments: !!o.attachments?.length, messageId: `<mock-${uid}@example.com>`, replyTo: [], attachments: [], body: o.html });
    if (o.inReplyTo) msgs.forEach((m) => { if (m.messageId === o.inReplyTo) m.answered = true; });
    return { messageId: `<mock-${uid}@example.com>` };
  },
  async saveDraft(o) { console.log('[demo] draft', o); },
  async createFolder({ accountId, name }) { (folders[accountId] ??= std()).push(f(name)); },
  async markAllRead({ accountId, folder }) { let n = 0; inFolder(accountId, folder).forEach((m) => { if (!m.seen) { m.seen = true; n++; } }); return { count: n }; },
  async scheduleSend({ message, at }) {
    const id = 's' + Date.now();
    scheduled.push({ id, at, to: message.to, subject: message.subject, accountId: message.accountId, message });
    return { id };
  },
  async listScheduled() { return { items: scheduled.map(({ message: _m, ...r }) => r) }; },
  async cancelScheduled({ id }) {
    const i = scheduled.findIndex((x) => x.id === id);
    return { message: i >= 0 ? scheduled.splice(i, 1)[0].message : null };
  },
  async setSyncSettings(s) { sync = s; },
  async getSyncSettings() { return sync; },
  async syncNow() { await wait(); },
  async requestNotificationPermission() { return { granted: true }; },
  async secureSet({ key, value }) { store.set(key, value); localStorage.setItem('mock_' + key, value); },
  async secureGet({ key }) { return { value: store.get(key) ?? localStorage.getItem('mock_' + key) }; },
  async getLaunchMessage() { return {}; },
  async addListener() { return { remove: async () => {} }; },
  async getAttachmentData({ accountId, uid, index }) {
    const a = find(accountId, uid)?.attachments[index];
    return { name: a?.name || 'file.txt', mime: 'text/plain', size: a?.size || 40, text: `${a?.name}: sample document used in the demo. Total due: $8,940.00. Due date: 30 December.` };
  },
  async listAttachments({ accountId }) {
    return { items: msgs.filter((m) => m.accountId === accountId && m.attachments.length).flatMap((m) => m.attachments.map((a) => ({ uid: m.uid, index: a.index, folder: m.folder, name: a.name, mime: a.mime, size: a.size, subject: m.subject, from: m.from, date: m.date }))) };
  },
  async deleteFromSender({ accountId, folder, email }) {
    let n = 0;
    inFolder(accountId, folder).forEach((m) => { if (m.from[0].email === email) { m.folder = 'Trash'; n++; } });
    return { count: n };
  },
  async snooze({ accountId, uid, until }) {
    const m = find(accountId, uid)!;
    m.folder = '__snoozed';
    const rec = { id: 'z' + Date.now(), accountId, messageId: m.messageId || '', subject: m.subject, from: m.from, until };
    snoozed.push(rec); return rec;
  },
  async listSnoozed() { return { items: snoozed }; },
  async unsnooze({ id }) {
    const i = snoozed.findIndex((s) => s.id === id);
    if (i >= 0) { const m = msgs.find((x) => x.messageId === snoozed[i].messageId); if (m) m.folder = 'INBOX'; snoozed.splice(i, 1); }
  },
  async scheduleFollowup(o) { const id = 'f' + Date.now(); followups.push({ ...o, id }); return { id }; },
  async listFollowups() { return { items: followups }; },
  async cancelFollowup({ id }) { const i = followups.findIndex((s) => s.id === id); if (i >= 0) followups.splice(i, 1); },
  async scheduleReminder() {},
  async cancelReminder() {},
  async setBriefing(b) { briefing = b; },
  async getBriefing() { return briefing; },
  async addToCalendar(o) { alert(`Added to calendar: ${o.title}`); },
  async openCalendarEvent() {},
  async getAgenda() {
    const d = new Date(); d.setHours(9, 30, 0, 0);
    const at = (days: number, h: number, m = 0) => { const x = new Date(d); x.setDate(x.getDate() + days); x.setHours(h, m, 0, 0); return x.getTime(); };
    return { granted: true, events: [
      { id: 1, title: 'Sales stand-up', begin: at(0, 9, 30), end: at(0, 9, 45), allDay: false, location: 'Teams', color: '#6366f1', calendar: 'Work' },
      { id: 2, title: 'Harborview incident review', begin: at(0, 14), end: at(0, 14, 30), allDay: false, location: 'Room 4B', color: '#ef4444', calendar: 'Work' },
      { id: 3, title: 'Q1 pipeline review with leadership', begin: at(1, 9), end: at(1, 10), allDay: false, location: 'Boardroom', color: '#6366f1', calendar: 'Work' },
      { id: 4, title: 'Discovery & Demo – Verde Energy', begin: at(2, 10), end: at(2, 11), allDay: false, location: 'Teams', color: '#14b8a6', calendar: 'Work' },
      { id: 5, title: 'Dinner at Mum’s', begin: at(4, 19), end: at(4, 21), allDay: false, location: '', color: '#ec4899', calendar: 'Personal' },
    ] };
  },
  async dictate() { return { text: prompt('(demo) Say something:') || '' }; },
  async authenticate() { return { ok: true, available: false }; },
  async getSharedContent() { return {}; },
  async shareFile({ name, text }) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text])); a.download = name; a.click(); },
  async checkNow() { await wait(600); return { results: Object.fromEntries(accounts.map((a) => [a.id, { ok: true, count: 0 }])) }; },
  async notificationStatus() {
    return { permission: true, enabled: true, channelImportance: 4, batteryUnrestricted: false, manufacturer: 'Browser', sdk: 0, realtime: true, syncEnabled: true,
      checks: Object.fromEntries(accounts.map((a) => [a.id, { at: Date.now() - 120_000, count: 0 }])) };
  },
  async testNotification() { return { posted: true }; },
  async openNotificationSettings() {},
  async requestBatteryExemption() {},
  async openAutostartSettings() { return { opened: false }; },
  async sealConfig({ passphrase, payload }) { return { data: await sealInBrowser(passphrase, JSON.parse(payload), accounts) }; },
  async openConfig({ passphrase, data }) {
    const payload = await openInBrowser(passphrase, data);
    const incoming = (payload.accounts || []) as Account[];
    delete payload.accounts;
    let added = 0;
    for (const a of incoming) {
      if (!accounts.some((x) => x.id === a.id)) added++;
      const { password: _pw, ...rest } = a;
      accounts = accounts.filter((x) => x.id !== a.id).concat(rest);
    }
    return { payload: JSON.stringify(payload), accounts: { added, updated: incoming.length - added }, idMap: {} };
  },
  async getInsets() { return {}; },
  async setSystemBars() {},
};
