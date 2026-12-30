# Tweakable Alarms

An alarms app that never lets an alarm be missed, built as a **Tweakable app** on the
**Tweakable Desktop** Kit (major 1): the user reshapes it by asking the Tweakable Assistant.

- **Alarms in the computer's time zone** (or one picked in Settings > General), stored as absolute
  instants; a zone change keeps each repeating alarm at its time of day.
- **Never missed**: an alarm whose time has passed rings - in its own small, always-on-top window,
  with a sound - until it is acknowledged or deferred, even if the computer was off at the time.
- **Repeats**: daily, weekly on chosen weekdays, monthly (a day / the first / the last day), yearly.
- **Keeps running**: closing the window asks whether to keep running in the background or exit; a
  tray icon; start at login in the background, and a watchdog that checks every minute that the app
  runs and responds (Windows, macOS, Linux; both on by default - see `docs/watchdog.md`).
- **English, French, German, Spanish and Japanese**, light + dark theme.

A paid app: a 14-day trial, then Tweakable Pro.

This README describes the app as shipped. The app is malleable: once its user reshapes it, the code
is the truth and this README can differ from it (the Assistant keeps `AGENTS.md` in step, not this
file).

## Getting it

Download it from
[its page on the Tweakable website](https://tweakable.app/kits/tweakable-desktop/apps/tweakable-alarms):
with the Kit, or the app alone for an installed Tweakable Desktop.
To install an app file, double-click it, or use the Assistant's Settings > Global >
Apps > "Import an app...". It starts with no alarms.

## Layout

A full-stack SvelteKit (adapter-node) app in TypeScript, with its own Node backend, its own SQLite
database (`data.db`, on `node:sqlite`) and its own Electron main process.

- `tweakable.json` - the manifest (identity `tweakable-alarms`, target Kit, build / run contract,
  paid).
- `electron/` - the main process (`main.cjs`: window, backend supervision, tray, close / exit;
  the Linux tray in `tray-linux.cjs`),
  the alarm engine (`alarms.cjs`), start at login (`autostart.cjs`), the watchdog (`watchdog.cjs`).
- `src/routes/` - the pages (home, `alarm-window/`) and the API (`api/alarms/`, `api/settings/`).
- `src/lib/` - `server/` (database, repositories + services), `common/` (time zone, repeat rules,
  the alarm type), `client/` (UI components).
- `scripts/` - the watchdog's check scripts and the optional KWin keep-above rule.
- `AGENTS.md` - the guide the Tweakable Assistant reads; read it before changing the app.

## Development

Run it from source on a checkout of the
[Tweakable Desktop](https://github.com/tweakableapp/tweakable-desktop) core (an unpackaged core), from the
core's folder:

```sh
KIT_APP_DIR=<this folder> npm start
```

Without a core, `npm install` then `npm run dev` serves the app in a browser - without the Electron
side: no titlebar actions, tray, alarm window or Assistant.

An app installer for an installed Kit is built and signed with the core's tools:
`npm run app:linux -- --app <this folder>` (also `app:win`), then `npm run app:sign`.

Checks:

```sh
npm run check        # svelte-check
npm run lint         # prettier + eslint
npm test             # unit tests (vitest)
npm run test:e2e     # end-to-end (Playwright; once: npx playwright install chromium)
```

## Contributing

Bug reports and ideas are welcome as issues; questions go to Discussions. Pull requests are not accepted
yet. See [CONTRIBUTING.md](CONTRIBUTING.md), and [SECURITY.md](SECURITY.md) for a security problem.

The code was developed privately: this repository's history starts at the version it was first published
at.

## License

Source-available under the Tweakable License - see [LICENSE](LICENSE) ([LICENSE.fr](LICENSE.fr)).
