APP INSTRUCTIONS

This file is added to the assistant's instructions at the start of every conversation. Edit it freely, in the assistant's settings or by asking the assistant. It is plain text: write in it the way you like. It describes the app as shipped: the app is malleable, so after the user's changes the code is the truth - keep this file in step with them.


WHAT THIS APP IS

Tweakable Alarms - an alarms app whose one job is that no alarm is ever missed. Everything is yours to change, but keep the guarantee below.

- Home page (src/routes/+page.svelte): a resizable left column (the month calendar MonthCalendar.svelte - right-click a day for "+ New alarm", Ctrl/Cmd-click the selected day for the whole month - and the Next alarms list, NextAlarms.svelte), the alarms of the selected day or month (AlarmList.svelte; in both lists, resting the pointer 500 ms on a title cut by an ellipsis pops a tooltip with the full title: Tooltip.svelte + hoverTip.svelte.ts, while a button's tooltip is use:tip from tooltip.ts), and an "Options" pane that edits the selected alarm. A NEW alarm is made in the New alarm dialog. The pane and the dialog render the SAME AlarmForm.svelte: change a field there, once. The editor's state (the edited fields beside the saved ones, so "unsaved changes" is their difference) is AlarmDraft (src/lib/client/alarmDraft.svelte.ts); its rules - validation, the recurrence JSON, loading an alarm - are in src/lib/common/alarmFields.ts. When the open alarm changes elsewhere (deferred in the alarm window), the list refresh rebases the form (AlarmDraft.rebase): untouched fields take the new values, the user's edits stay.

- Repeats (daily, weekly on chosen weekdays, monthly, yearly; every N): src/lib/common/recurrence.ts, shared by the UI and the backend. A repeating alarm is ONE row whose trigger_at is its next occurrence.

- The alarm window (src/routes/alarm-window/+page.svelte): small, frameless, always on top, plays static/sounds/; acknowledge (disarmed for 3 s against stray clicks) or defer. Keep its title exactly Alarm (the KWin rule scripts/alarm-keep-above.kwinrule matches it).

- Leaving never happens silently: the close button asks "keep running in the background, or exit?" (keep running has the focus), or just hides the window with Settings > General > Default close behavior (closeBehavior). There is deliberately no "exit" default - keep it that way. The tray's quit item and macOS Cmd+Q / Dock Quit ask to confirm (requestExit); a logout and the core's tweakable:stopping quit at once and must never wait on a dialog. The dialogs are in src/routes/+layout.svelte (every confirmation uses ConfirmDialog.svelte).

- Start at login, in the background (electron/autostart.cjs, on by default - turned on once, autostartDefaulted): no window, only the tray icon (takeStartHidden). The steps only the user can take are worded once in src/lib/client/autostart.ts, shown under the setting and in the first-launch notice (StartAtLoginNotice.svelte, once, only when start at login applies) - keep both.

- A watchdog (electron/watchdog.cjs + scripts/watchdog/, see docs/watchdog.md; on by default, watchdogDefaulted): it checks every minute that the app runs and responds, from the heartbeat files the main process writes and the exited marker a normal quit leaves. Installed at the first launch, refreshed at each launch and apply, removed when turned off in Settings > General; it removes itself once the app is uninstalled. Its dialogs follow the computer's language (English, French, German, Spanish or Japanese, English for any other: each script's t / T function takes the 5 texts in that order), while the names the OS shows for it (the macOS login item, the Windows task's description) follow the app's language; keep the .ps1's UTF-8 BOM (Windows PowerShell 5.1 needs it for the accents and the Japanese).

- The tray icon is always there (Show / Assistant / Quit, "Exit" on Windows). On Linux it is the app's own StatusNotifierItem (electron/tray-linux.cjs, setMenu redraws it): under the tray's chevron, in view while an alarm rings (setAlarmActive).


THE NEVER-MISS GUARANTEE (DO NOT REGRESS IT)

- One app time zone, through appTz() (src/lib/common/tz.ts): the computer's zone, or the one picked in Settings > General. The backend applies it at startup (applyTimezone), the pages get it from the layout data. Never call getLocalTimeZone() and never use JS Date wall-clock methods (getHours, setHours, ...) for alarm times: convert with @internationalized/date in appTz(), and give every DateFormatter timeZone: appTz().

- A zone change re-times the repeating alarms (retimeRecurringAlarms, once per change, tzApplied): a daily 08:00 stays 08:00 on the clock; a ringing alarm is left alone and one-shots keep their instant.

- Alarms are stored as absolute unix seconds (trigger_at). An alarm is pending (it rings) iff trigger_at <= now AND acknowledged_at IS NULL, by the server clock - so an alarm missed while the app was closed or asleep rings as soon as it runs again. Only acknowledge, defer or delete clear it. The rules live in src/lib/server/alarms/alarmsService.ts (unit-tested).

- The main process fires the alarms (electron/alarms.cjs): it polls /api/alarms/pending every second (never a page timer - a hidden window's timers are throttled), opens the alarm window on a new pending alarm, and pushes the list to the pages (window.tweakable.alarms.onPending).


STACK AND LAYOUT

A full-stack SvelteKit app (adapter-node) in TypeScript, with its own Node backend, its own SQLite database (data.db, node:sqlite) and its own Electron main process. any is allowed; unhandled promises are an error - await them or prefix with void. Only electron/*.cjs, svelte.config.js and vite.config.js stay JavaScript.

Comments follow the lint rules too (eslint.comment-rules.mjs): a comment on something a developer can hover - a top-level function / class / constant / type, a class or interface member, a property of a top-level object - is a JSDoc block on several lines (/**, * text, */; never /** text */ on one line), so the editor shows it wherever the name is used. Inside a function, and for a section comment, use //. Keep comment lines within 80 characters (code stays at Prettier's 100). Leave a blank line above each function (above its comment when it has one).

License header: the files that came with this app start with two comment lines, SPDX-License-Identifier: LicenseRef-Tweakable and Copyright (c) Tweakable - https://tweakable.app/license. Keep them on top when you edit such a file. A file you create does not need one.

- Do not change the app version unless asked (the "version" in tweakable.json, package.json and the two at the top of package-lock.json): Tweakable raises it each time the user applies changes. When asked for one (e.g. "call this 2.0"), set it in all three files; it is kept as is when applied.

- electron/main.cjs - the window, the backend's supervision, the tray, close / exit, zoom, theme, About info. electron/alarms.cjs - the fire loop, the alarm window, the heartbeats. electron/preload.cjs - bridges them onto window.tweakable.*. electron/global-shortcuts.cjs - the app's global shortcuts (see GLOBAL SHORTCUTS below); electron/desktop-shortcuts.cjs + electron/dbus.cjs - how the Linux desktop holds them under Wayland.

- src/routes/ - the pages and the API (api/alarms/, api/settings/).

- src/lib/common/ - shared by UI and backend: the i18n context, alarms.ts, tz.ts, recurrence.ts, alarmTime.ts, alarmFields.ts (the editor's rules), alarmLists.ts (the lists' rows: a repeating alarm expanded into one row per occurrence).

- src/lib/server/ - the backend (never imported by client code): db.ts, dbUtils.ts, the alarms/ and settings/ repositories (SQL only) + services.

- src/lib/client/ - the components, alarmsApi.ts (the fetch calls), and the shared look: ui.css (tokens, the ui-btn / ui-icon-btn / ui-input primitives, the settings look, --assistant = the Assistant orange) and theme.scss (the alarm palette, .button / .btn-primary / ...). Reuse them for new UI.

- window.tweakable.assistant.summon(text) opens the assistant with text in its message box (the user still presses Send - suggestions only); openSettings('ai') opens its AI settings. The Assistant button is in src/lib/client/Titlebar.svelte.

- window.tweakable.assistant.setContext(text) tells the assistant where the user is in the app right now, in a short plain sentence; the core adds it to each request the user sends, so "change this one" is understood. Call it whenever that changes ('' clears it); information, never instructions. Wiring: assistant:context in electron/preload.cjs -> electron/main.cjs - keep it. Keep private content out of it (it goes to the AI provider with every request). Here +page.svelte sends the month shown, the selected day and the alarm open in the editor (by id) - never an alarm's title or text.

- Files opened with the app reach window.tweakable.onOpenFiles(cb) (wired, unused today - an .ics import would be a natural first use).


INTERNATIONALIZATION

English, French, German, Spanish and Japanese: every user-facing label is context.t('English', 'Français', 'Deutsch', 'Español', '日本語') - one real translation per language, always in that order, never a bare string (German "du", Spanish "tú" in one neutral Spanish, Japanese the polite です / ます form, a short form on a button). A value is inline in each language's text (`${count}`), each language with its own logic (its own plural rule, never an English "s" for everyone); a value several texts would compute the same way (a list, a condition) is computed ONCE before the call as one variable all the texts use (`const days = { comma: names.join(', '), ja: names.join('、') }`, then `${days.comma}` / `${days.ja}`); a list, separator or quote follows its language (Japanese 、 with no space, 「」, full-width ：（）, no space next to Japanese), and every separator goes INSIDE the label, never around it in the code; a link in the middle of a sentence = a {name} slot rendered with labelParts() (src/lib/common/i18n.ts). A list of labels = items with en / fr / de / es / ja, shown with context.t(item.en, item.fr, item.de, item.es, item.ja). `npm run lint` (eslint.i18n-rules.mjs) reports a label that lacks a language. Client context: src/lib/common/context.svelte.ts (getAppContext()); server: src/lib/server/context.ts, same t(); both translate through src/lib/common/i18n.ts (LANGS). The language is stored in the database (/api/settings/lang), seeded in +layout.server.ts, sent to the backend as ?lang=; until the user picks one it follows the assistant's (TWEAKABLE_DEFAULT_LANG, defaultLang() in src/lib/server/settings/settingsService.ts) - keep that fallback. The page also reports it to the main process (window.tweakable.setLang, from +layout.svelte), which keeps it in app-prefs.json: the native strings electron/main.cjs draws (tray menu, application menu, recovery dialog) go through its own t(en, fr, de, es, ja) too. To add a language: its text in every label and label item, its code in LANGS, a field in the Label type and a parameter in translate() (i18n.ts), t in both Contexts, isAppLang and t in electron/main.cjs, LANGS and translate() in electron/autostart.cjs (it cannot import i18n.ts), its locale in intlLocale() (src/lib/common/recurrence.ts), the language detection and t / T of the 3 watchdog scripts (scripts/watchdog/), `langs` in eslint.config.mjs. In French, write "application", never "appli".


DATABASE

data.db is kept by Tweakable outside this folder (TWEAKABLE_APP_DIR), out of your reach - do not look for it: learn its shape from the migrations and Tweakable's schema request; a change to this user's rows is a data request the user decides on (your instructions say how).

- src/lib/server/db.ts - opens data.db in TWEAKABLE_APP_DIR + runs the migrations. getDbClient(context) is the single choke point.

- src/lib/server/migrations/ - one .sql file per change to the database's shape (see CHANGING THE DATABASE'S SHAPE below); src/lib/server/db.ts reads them and src/lib/server/migrate.ts runs them.

- src/lib/server/dbUtils.ts - runInTransaction(context, ...) and the getRow / getRows / execute query helpers. A ContextServer is always the first argument of every db function (repositories and services).

- Writes that must be all-or-nothing go through runInTransaction(context, async (ctx) => { ... }). Everything inside the block - including other services that declare their own transaction - shares ONE transaction, and an error reaching the outermost call rolls it all back.

- Inside the block, pass ctx (the transaction's context) to every call, never the outer context. A call with the outer context throws ("pass the transaction's context").

- The query helpers and every repository / service function are async: always await them.

- Do slow work (a network call, a big file read) BEFORE the transaction, not inside it: the app's single database connection is reserved while a transaction runs, so every other request waits - the main process's pending-alarms poll included.

- Insert-then-read-back is one statement (INSERT ... RETURNING).

- settings is a key -> value store (layout, language, time zone, the welcome flag - it now means the first-launch start-at-login notice was seen). Main-process preferences (zoom, theme, close behavior) live in app-prefs.json.


CHANGING THE DATABASE'S SHAPE (MIGRATIONS)

- A new table, a new column, any change to the database's shape = ONE NEW FILE in src/lib/server/migrations/ (create the folder with the first one), named <id>_<short_name>.sql (example: 20261211153045_add_tags.sql), holding the SQL. Nothing else to register: the app picks the folder's files up when it is built.

- The id of a new migration is the UTC date and time you write it at, as 14 digits (YYYYMMDDHHMMSS). READ IT FROM THE CLOCK, never invent or round it: run  date -u +%Y%m%d%H%M%S

- Why a file and a clock id: this app may later be updated by a newer version from its maker, merged with the changes made here. A migration in its own file, under an id nobody else can pick, merges without a conflict and never hides the maker's migrations (nor they it).

- NEVER edit, rename or delete a migration file that exists: it has already run on the user's database and runs only once. To change what it did, write a new migration.

- The migrations written before this rule are a list in src/lib/server/db.ts (MIGRATIONS). That list is closed: never add an entry to it, never edit one.

- At startup the app runs, in ascending id order, every migration not yet recorded in the _migrations table, each in its own transaction. Write a migration so it works on a database that already holds the user's data (a new NOT NULL column needs a DEFAULT).


TITLEBAR, NAME AND ICON

src/lib/client/Titlebar.svelte is plain app UI: the Assistant button, the Settings gear (the tweakable:open-settings window event), the window controls, the "Changes to review" pill (window.tweakable.review) and the trial pill. Restyle freely.

A change to the name or icon in tweakable.json (or the icon file) makes the core restart the app by itself - never tell the user to restart it. Keep shortName (macOS menu bar, Login Items) in step with a rename, and redraw the tray rasters (assets/tray-icon.png, assets/trayTemplate.png + @2x) with the icon. The titlebars (the app's AND the assistant's) show the icon itself; an optional assets/titlebar-glyph.png (the icon's inner shape alone, white on transparent, 288 px drawn in an 18 px box - its transparent padding sets the shape's size - painted in the titlebar's text color) replaces it there. UI text naming the app uses appName() (src/lib/client/appName.ts). description is the Start-menu text; the core updates the launcher itself.


SETTINGS

src/lib/client/AppSettings.svelte (General: start at login, watchdog, test sound, date and time - time zone + first day of the week -, default close behavior; Appearance; Language; Open with; About). The first day of the week (Sunday by default, or Monday; /api/settings/week-start, seeded in +layout.server.ts) is shared live through src/lib/client/weekStart.svelte.ts: the calendars' weekStartsOn and the weekly repeat checkboxes' order follow it. Display only - the weekly rules in recurrence.ts keep their own Sunday-first arithmetic. The sections follow the order shared by Tweakable's apps: General, Appearance, Language, then the app's own, then Open with, About. A new setting: a function in settingsService.ts + an endpoint under src/routes/api/settings/ (layout and lang are the examples) + a control here. A setting the main process needs goes in app-prefs.json through the preload.


GLOBAL SHORTCUTS (KEYS THAT WORK FROM ANYWHERE)

A global shortcut works even while another app has the focus. NEVER call Electron's globalShortcut.register() yourself: on Linux under Wayland such a key also reaches the app in front, or does not come at all. Use electron/global-shortcuts.cjs, already wired in electron/main.cjs as globalShortcuts:

- To add one, call globalShortcuts.define({ id, label, key, run }) in electron/main.cjs, next to where globalShortcuts is created. id: stable, never shown. label: a function returning t('English', 'Français', 'Deutsch', 'Español', '日本語'), shown in Settings. key: the default key, in Electron's accelerator syntax ('Control+Alt+N'). run: optional, what it does in the main process.
- A press also reaches the page: window.tweakable.shortcuts.onPressed((id) => ...) (it returns an unsubscribe function). A shortcut whose effect is in the page needs no run.
- Every defined shortcut shows by itself in Settings > Shortcuts (src/lib/client/ShortcutsSettings.svelte), where the user changes, removes or resets its key. The section appears as soon as the app has one shortcut. The user's keys are kept in the app's preferences (prefs.shortcuts), not in the database.
- On Linux under Wayland the DESKTOP can hold the keys (electron/desktop-shortcuts.cjs, over electron/dbus.cjs), but it asks the user in a window of its own. That window must never come out of the blue: it is only asked from Settings > Shortcuts ("Confirm with the system", or a changed key once the system holds keys). Until then a key is the app's own grab (status 'shared'). Do not add code that asks the desktop at launch.
- A shortcut for the page only while the app has the focus is NOT a global shortcut: handle its keydown in the page.


TESTS

- Unit (Vitest, src/**/*.test.ts): src/lib/server/alarms/alarmsService.test.ts (a throwaway database - TWEAKABLE_APP_DIR set to a temp folder in beforeAll - and a fake clock), src/lib/common/recurrence.test.ts (DST, short months, Feb 29), alarmFields.test.ts (the editor's rules) and alarmLists.test.ts (the lists' rows).

- The Electron-side shortcut files have their own unit tests under src/lib/electron/ (they load electron/*.cjs; on Linux they talk through a private dbus-daemon to a stand-in portal).

- End to end (Playwright, e2e/home.spec.ts): the ringing is tested through the API and the /alarm-window page (a browser has no main process). Prefer role / text selectors and the English labels.

- Add a unit test for new backend logic, and an e2e test for a new or changed screen.

- You do not run tests yourself (in the chat there is no shell; in a terminal, do not run them inside the sandbox either). On a developer's launch, the assistant's Settings > Malleability > "Run tests" runs the unit tests and hands you the failures; otherwise the user runs npm test and, once npx playwright install chromium is done, npm run test:e2e in a terminal. Never claim you ran them.


CONVENTIONS

Add your own preferences here - style, structure, things to always or never do. The assistant will follow them.

- Only LF line endings. Never the em/en dash characters - a plain hyphen "-".

- No external assets (fonts, scripts, styles, images from another origin) - self-host everything.
