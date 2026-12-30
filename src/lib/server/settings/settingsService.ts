// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// settingsService.ts - business logic for persisted app settings: the UI
// layout, the interface language, the welcome dialog's "seen" flag and the time
// zone.
//
// Each is one key in the generic settings store; the UI layout (pane sizes, the
// editor zoom, the Settings section list's width) is stored under one key as
// JSON. Validation lives here (the repository only does SQL); every write goes
// through runInTransaction, context first, like the alarms service.
//==============================================================================

import { runInTransaction } from '../dbUtils';
import { getSetting, upsertSetting } from './settingsRepository';
import type { ContextServer } from '../context';
import { LANGS, type Lang, normalizeLang } from '../../common/i18n';
import { appTz, isValidTz, setAppTz, systemTz } from '$lib/common/tz';
import { nowSecs, retimeRecurringAlarms } from '../alarms/alarmsService';

export interface Layout {
  leftW?: number;
  topH?: number;
  /**
   * The editor pane's own zoom (the bottom-right section of the home page).
   */
  sectionZoom?: number;
  /**
   * Width of the Settings modal's section list (AppSettings.svelte), saved on
   * its own.
   */
  settingsNavW?: number;
}

const LAYOUT_KEY = 'layout';
const LAYOUT_FIELDS: (keyof Layout)[] = ['leftW', 'topH', 'sectionZoom', 'settingsNavW'];
const LANG_KEY = 'lang';

/**
 * Keep only the known numeric fields, so a malformed body can't store junk.
 * Returns null if nothing usable is present.
 */
function sanitizeLayout(value: unknown): Layout | null {
  if (!value || typeof value !== 'object') return null;
  const source = value as Record<string, unknown>;
  const out: Layout = {};
  for (const key of LAYOUT_FIELDS) {
    const n = source[key];
    if (typeof n === 'number' && Number.isFinite(n)) out[key] = n;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * The saved layout ({ leftW?, topH?, sectionZoom?, settingsNavW? }), or null if
 * none/invalid.
 */
export async function getLayout(context: ContextServer): Promise<Layout | null> {
  const raw = await getSetting(context, LAYOUT_KEY);
  if (!raw) return null;
  try {
    return sanitizeLayout(JSON.parse(raw));
  } catch {
    return null;
  }
}

/**
 * Persist the layout (validated + stored as JSON) in one transaction. The given
 * fields are MERGED into the saved ones, so the page (pane sizes + zoom) and
 * the Settings modal (its section list's width) each save their own part
 * without overwriting the other's.
 */
export async function saveLayout(context: ContextServer, layout: unknown): Promise<void> {
  const clean = sanitizeLayout(layout);
  if (!clean) {
    throw new Error(
      context.t(
        'Invalid layout.',
        'Disposition invalide.',
        'Ungültiges Layout.',
        'Disposición no válida.',
        '無効なレイアウトです。',
      ),
    );
  }
  await runInTransaction(context, async (ctx) =>
    upsertSetting(ctx, LAYOUT_KEY, JSON.stringify({ ...(await getLayout(ctx)), ...clean })),
  );
}

// The app's OWN interface language (one of LANGS, i18n.ts), persisted in the
// app's database. Seeded on the server (+layout.server.ts) so the first render
// is already in the right language, and switched live from Settings > Language.

/**
 * The language the app starts in while none is saved: the one the Core passes
 * (its assistant's language, TWEAKABLE_DEFAULT_LANG), else English - also when
 * the app runs without a Core.
 */
export function defaultLang(): Lang {
  return normalizeLang(process.env.TWEAKABLE_DEFAULT_LANG);
}

/**
 * The interface language: the one saved in Settings > Language, else
 * defaultLang().
 */
export async function getLang(context: ContextServer): Promise<Lang> {
  const saved = await getSetting(context, LANG_KEY);
  return saved !== null && LANGS.includes(saved) ? saved : defaultLang();
}

/**
 * Persist the interface language (coerced to a supported value) in one
 * transaction.
 */
export async function saveLang(context: ContextServer, lang: unknown): Promise<Lang> {
  const clean = normalizeLang(lang);
  await runInTransaction(context, (ctx) => upsertSetting(ctx, LANG_KEY, clean));
  return clean;
}

/**
 * Whether the welcome dialog (shown on the app's first launch) was already
 * dismissed. Seeded on the server (+page.server.ts) so the dialog never flashes
 * for a returning user.
 */
const WELCOME_SEEN_KEY = 'welcomeSeen';

/**
 * True once the user has dismissed the first-launch welcome dialog.
 */
export async function getWelcomeSeen(context: ContextServer): Promise<boolean> {
  return (await getSetting(context, WELCOME_SEEN_KEY)) === '1';
}

/**
 * Remember that the welcome dialog was dismissed, so it is not shown again.
 */
export async function markWelcomeSeen(context: ContextServer): Promise<void> {
  await runInTransaction(context, (ctx) => upsertSetting(ctx, WELCOME_SEEN_KEY, '1'));
}

/**
 * The app's time zone (Settings > General > Time zone): '' (none saved) =
 * follow this computer's zone, else an IANA zone the user picked. Every alarm
 * time is read and written in it (common/tz.ts). The zone the recurring alarms
 * were last timed in is kept beside it (TZ_APPLIED_KEY), so a change - a new
 * pick, or this computer's zone moving between two launches - re-times them
 * once.
 */
const TZ_KEY = 'timezone';
const TZ_APPLIED_KEY = 'tzApplied';

export interface TimezoneState {
  /**
   * The saved pick: '' = follow this computer.
   */
  setting: string;
  /**
   * The zone the app uses now.
   */
  effective: string;
  /**
   * This computer's zone.
   */
  system: string;
}

/**
 * The saved time zone pick ('' = follow this computer).
 */
async function getTimezoneSetting(context: ContextServer): Promise<string> {
  const saved = (await getSetting(context, TZ_KEY)) ?? '';
  return isValidTz(saved) ? saved : '';
}

export async function getTimezoneState(context: ContextServer): Promise<TimezoneState> {
  return { setting: await getTimezoneSetting(context), effective: appTz(), system: systemTz() };
}

/**
 * Make the saved pick (else this computer's zone) the app's zone for this
 * process, and re-time the recurring alarms when it differs from the zone they
 * were timed in. Run at server start (hooks.server.ts) and after a change. A
 * new database only records the zone (no alarm yet).
 */
export async function applyTimezone(context: ContextServer): Promise<string> {
  const setting = await getTimezoneSetting(context);
  setAppTz(setting || systemTz());
  const zone = appTz();
  await runInTransaction(context, async (ctx) => {
    const applied = await getSetting(ctx, TZ_APPLIED_KEY);
    if (applied === zone) return;
    if (applied) {
      const n = await retimeRecurringAlarms(ctx, nowSecs());
      console.log(`[alarms] time zone ${applied} -> ${zone}: ${n} recurring alarm(s) re-timed`);
    }
    await upsertSetting(ctx, TZ_APPLIED_KEY, zone);
  });
  return zone;
}

/**
 * Save the time zone pick ('' = follow this computer) and apply it at once.
 */
export async function saveTimezone(context: ContextServer, zone: unknown): Promise<TimezoneState> {
  const clean = typeof zone === 'string' ? zone.trim() : '';
  if (clean && !isValidTz(clean)) {
    throw new Error(
      context.t(
        'Unknown time zone.',
        'Fuseau horaire inconnu.',
        'Unbekannte Zeitzone.',
        'Zona horaria desconocida.',
        '不明なタイムゾーンです。',
      ),
    );
  }
  await runInTransaction(context, (ctx) => upsertSetting(ctx, TZ_KEY, clean));
  await applyTimezone(context);
  return await getTimezoneState(context);
}

/**
 * The calendar's first day of the week (Settings > General > Date and time): 0
 * = Sunday (the default), 1 = Monday.
 * Display only - the weekly repeat rules count their weeks on their own
 * (recurrence.ts). Seeded on the server (+layout.server.ts) so the first render
 * already lays the weeks out right.
 */
const WEEK_START_KEY = 'weekStart';

export type WeekStart = 0 | 1;

/**
 * The calendar's first day of the week: 0 = Sunday (default), 1 = Monday.
 */
export async function getWeekStart(context: ContextServer): Promise<WeekStart> {
  return (await getSetting(context, WEEK_START_KEY)) === '1' ? 1 : 0;
}

/**
 * Persist the first day of the week (coerced to 0 | 1) in one transaction.
 */
export async function saveWeekStart(context: ContextServer, value: unknown): Promise<WeekStart> {
  const clean: WeekStart = value === 1 || value === '1' ? 1 : 0;
  await runInTransaction(context, (ctx) => upsertSetting(ctx, WEEK_START_KEY, String(clean)));
  return clean;
}
