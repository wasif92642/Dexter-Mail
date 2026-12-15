# Dexter Mail — personal email client for Android and desktop

One React + TypeScript UI, two shells: an Android app (Capacitor, native Java mail engine with JavaMail) and a desktop app (Electron, Node mail engine).

## Screenshots

Captured from the built-in demo mode (`npm run dev`) with sample data.

| Inbox | Daily plan | Worth reading |
|---|---|---|
| <img src="docs/screenshots/01-inbox.png" width="220"> | <img src="docs/screenshots/02-daily-plan.png" width="220"> | <img src="docs/screenshots/03-worth-reading.png" width="220"> |

| Tell AI | Tasks | Calendar | AI automations |
|---|---|---|---|
| <img src="docs/screenshots/04-tell-ai.png" width="170"> | <img src="docs/screenshots/06-tasks.png" width="170"> | <img src="docs/screenshots/05-calendar.png" width="170"> | <img src="docs/screenshots/07-ai-automations.png" width="170"> |

## Features

- **Multiple accounts** over IMAP/SMTP, auto-configured for Gmail, Outlook, Yahoo, iCloud, Zoho, AOL, GMX and Yandex, with manual server settings for anything else
- **Unified "All Inboxes"** plus every folder of every account, including custom and nested folders (Sent, Drafts, Junk, Trash and Archive are auto-detected)
- Read HTML mail safely: sanitized, remote images blocked until you tap, inline images shown, attachments open in Android apps
- Reply, reply all, and forward (original attachments included). Drafts are saved to the server and sent mail is copied to Sent.
- Server-side search, filter chips (Unread, Flagged, Attachments), multi-select (long-press), flag, mark read/unread, move, archive, junk, delete, and create folders
- **AI** with your own key: OpenAI, Google Gemini, OpenRouter, Anthropic Claude, or any OpenAI-compatible endpoint (Groq, Ollama, LM Studio and so on)
  - **Choose which accounts AI can use** (Settings → AI assistant): mail from a turned-off account is never sent to the AI provider, which also saves tokens
  - AI write and AI reply from a short instruction
  - **AI typing**: inline continuation suggestions while you type (tap to accept)
  - Fix grammar, improve, shorten, lengthen, formal or friendly tone, translate (on a selection or the whole text)
  - Summary, smart reply suggestions, and translation of received mail
- **Grammar and spell check** through LanguageTool, with one-tap fixes, plus the Android keyboard's own autocorrect
- **Web search**: opens Google, DuckDuckGo or Bing in an in-app browser, or "Ask AI" with live web results (Gemini, OpenRouter, OpenAI and Claude)
- **Notifications**: heads-up pop-ups, full content on the lock screen, grouped per account, with *Mark read* and *Delete* buttons. Tapping one opens the message.
  - Background check every 15 minutes or more (WorkManager, survives reboot)
  - Optional **instant push** (IMAP IDLE foreground service) that shows new mail within seconds
- **Time savers (v1.1)**: account names (labels) kept separate from the sender name, configurable swipe actions, undo send, scheduled send (with a Scheduled list), templates, contact autocomplete, Mark all read, one-tap unsubscribe, verification-code copy (in the app and from the notification), and quick reply from the notification
- **Productivity (v1.2)**: bottom tabs for Mail, Today, Tasks and Calendar
  - Tasks with reminders (Done and "In 1 hour" buttons on the notification), email → task, AI to-do extraction, follow-up reminders ("remind me if no reply")
  - Snooze, pins, conversation view, smart tabs (Important, Needs reply, People, Updates, Newsletters, Promotions) plus AI sort
  - Meeting invites (.ics) with Yes/Maybe/No, Add to phone calendar, AI "create event", agenda from your phone calendar, insert availability
  - Daily AI briefing and morning notification, Ask your inbox (AI Q&A with sources), thread summary, attachment summaries (PDF, images, Word), auto-drafted replies
  - Rules, VIP senders, quiet hours, bulk sender cleanup, Files hub, offline cache of opened mail
  - Formatting toolbar, voice dictation, multiple signatures, text shortcuts (`;thx`), send & archive
  - Fingerprint app lock, home-screen widget, Share to Dexter / mailto: links, backup and restore
  - Notification check-up screen (permission, pop-up, battery, autostart, test notification)
- **Daily plan and automations (v1.3)**
  - The Today tab turns mail, tasks and events into a short summary, a prioritized checklist, "worth reading" notes and a safe-to-skip list
  - **Tell AI** (typed or spoken): creates tasks, calendar events, email drafts and inbox rules, each confirmed before it runs
  - Optional automations (off by default): daily plan, emails → tasks, reply drafts (never sent), inbox sorting. They run while the app is open.
- **Move your setup between devices (v1.4)**: export one password-protected config file (accounts with passwords, AI keys, rules, tasks, templates, signatures, preferences) and import it on any phone or computer
- **Folders (v1.4)**: when a server has several folders for one purpose (Sent, Sent Items, INBOX.Sent), one is used and shown in the main list; the others are grouped under *Duplicate folders*
- Light and dark themes, drawn edge-to-edge under transparent system bars. Passwords and AI keys are stored encrypted with the Android Keystore.

## Build and install

Requirements: **Node 18+** and **Android Studio** (it includes the Android SDK and a compatible JDK). Don't run Gradle with JDK 25, because Gradle 8.11 doesn't support it.

```bash
npm install
npm run android        # builds the web UI, syncs it into /android, opens Android Studio
```

In Android Studio:
- **Run ▶** with your phone plugged in (USB debugging on) to install it directly, or
- **Build → Build App Bundle(s)/APK(s) → Build APK(s)** to get `android/app/build/outputs/apk/debug/app-debug.apk`, which you can copy to the phone and install.

After changing UI code, run `npm run sync` and press Run again.

UI-only development in a desktop browser (uses demo data): `npm run dev`.

## Desktop app (Windows)

```powershell
npm install
npm --prefix desktop install
npm --prefix desktop start      # run it
npm --prefix desktop run dist   # installer and portable .exe in desktop/release
npm --prefix desktop test       # mail engine tests against local fake servers
```

The builds are unsigned, so Windows SmartScreen asks for confirmation on first run. Closing the window keeps the app in the tray so that mail checks, reminders and scheduled sends continue; quit from the tray icon.

Differences from the phone: no app lock, home-screen widget or notification action buttons; the calendar shows events added in Dexter Mail (it cannot read your computer's calendars); dictation uses Windows + H.

## Moving your setup

**Settings → Move setup between devices → Export config file**, choose a password, then **Import config file** on the other device (also offered on the first-run screen). This is a one-time copy, not live sync. Importing adds and updates; it does not delete. Snoozed, follow-up and scheduled items stay on the device that created them, so nothing is sent twice.

## Account tips

| Provider | What to use as password |
|---|---|
| Gmail | Turn on 2-Step Verification, then create an **App Password** at https://myaccount.google.com/apppasswords |
| Outlook/Hotmail | An app password (account.microsoft.com → Security). Some work/school tenants block IMAP password login. |
| Yahoo / AOL | Account Security → Generate app password |
| iCloud | appleid.apple.com → App-Specific Passwords |
| Own domain / cPanel | Usually `mail.yourdomain.com`, IMAP 993 SSL, SMTP 465 SSL |

## Making pop-up notifications reliable

1. Allow notifications when the app asks on Android 13 and later.
2. Android Settings → Apps → Dexter Mail → Notifications → *New email*: turn on **Pop on screen** and **Lock screen**.
3. Android Settings → Apps → Dexter Mail → Battery → **Unrestricted**. This matters on Xiaomi, Samsung, Oppo and Vivo phones.
4. For near-instant alerts, turn on **Settings → Instant push** in the app.

## Project layout

```
src/                      React UI
  App.tsx                 navigation, back button, notification taps
  components/             MailList, MessageView, Compose, Drawer, AccountSetup, Settings, WebSearch
  ai/ai.ts                multi-provider AI client and email helpers
  ai/grammar.ts           LanguageTool grammar check
  lib/mail.ts             JS ↔ native bridge (desktopBridge.ts = Electron, mailMock.ts = browser demo)
  lib/config.ts           config file export / import
desktop/                  Electron app: main.cjs (window, tray), backend.cjs (API and jobs), mailclient.cjs (IMAP/SMTP)
android/app/src/main/java/com/dextor/mail/mail/
  MailPlugin.java         Capacitor plugin exposed to JS
  MailClient.java         IMAP/SMTP: folders, messages, search, send, drafts, attachments
  AccountStore.java       encrypted storage (accounts, keys, sync state)
  Notifier.java           heads-up / lock-screen notifications
  SyncWorker.java         periodic background check + scheduling
  PushService.java        IMAP IDLE foreground service (instant push)
  NotificationActionReceiver.java, BootReceiver.java
```

## Privacy notes

- Mail goes directly between your phone and your mail servers. There is no middle server.
- Text sent to AI features goes to the AI provider you configured. The *Spell check* button sends the draft to api.languagetool.org.

## Contributing

Issues and pull requests are welcome. Fork the repo, create a branch from `develop`, run `npm run build` to check the types, and open a pull request. Please never commit API keys, passwords, keystores or `local.properties`.

## License

MIT, see [LICENSE](LICENSE).
