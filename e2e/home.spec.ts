// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license

import { expect, test, type Locator, type Page } from '@playwright/test';

// END-TO-END tests - a real browser driving the running app (front-end + its
// own Node backend + SQLite database), i.e. the whole stack. Run with `npm run
// test:e2e` (after a one-time `npx playwright install chromium`).
//
// The tests share ONE server + database (a fresh one per run), and the first
// one checks the first-launch start-at-login notice - so they run in order, one
// after the other. In a plain browser there is no Electron main process: no
// fire loop and no alarm window opening by itself, so the ringing is checked
// through the API and the /alarm-window page directly.
test.describe.configure({ mode: 'serial' });

/**
 * Today and tomorrow in the app's zone, as YYYY-MM-DD. A fresh database follows
 * this computer's zone, which the test runner shares with the app's backend.
 */
const APP_ZONE = new Intl.DateTimeFormat().resolvedOptions().timeZone;

function appDay(offsetDays: number): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: APP_ZONE }).format(d);
}

/**
 * The 1st of next month in the app's zone, as YYYY-MM-DD.
 */
function nextMonthFirst(): string {
  const [y, m] = appDay(0).split('-').map(Number);
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
}

/**
 * A day (YYYY-MM-DD, this month or the next) in the left calendar. A next
 * month's day is only a greyed-out, unclickable day in the current month
 * (tomorrow, on a month's last day), so the calendar moves to the next month
 * first.
 */
async function dayInCalendar(page: Page, ymd: string): Promise<Locator> {
  const calendar = page.locator('.left-calendar');
  await calendar.locator('.cal-day').first().waitFor();
  const day = calendar.locator(`.cal-day[data-value="${ymd}"]:not([data-outside-month])`);
  if ((await day.count()) === 0) {
    await calendar.getByRole('button', { name: 'Next month', exact: true }).click();
  }
  return day;
}

const tomorrowInCalendar = (page: Page) => dayInCalendar(page, appDay(1));

test('tells an installed app at its first launch that it starts at login, only once', async ({
  page,
}) => {
  // A plain browser has no Electron bridge: stand in for its start-at-login
  // answer (an installed app, turned on by default). Without it the notice
  // stays hidden.
  await page.addInitScript(() => {
    (window as any).tweakable = {
      autostart: {
        get: async () => ({
          supported: true,
          enabled: true,
          reason: '',
          blocked: false,
          platform: 'linux',
        }),
      },
    };
  });
  await page.goto('/');
  const notice = page.getByRole('dialog', { name: 'Starts at login' });
  await expect(notice).toBeVisible();
  await notice.getByRole('button', { name: 'OK' }).click();
  await expect(notice).toHaveCount(0);

  // Dismissing it is remembered in the database: it does not come back.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Calendar' })).toBeVisible();
  await expect(notice).toHaveCount(0);
});

test('shows the calendar and alarm list; the editor only once an alarm is selected', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Calendar' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Next alarms' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Alarms', exact: true })).toBeVisible();
  // Nothing selected (fresh database): no Options pane, no Delete / Cancel /
  // Save bar.
  await expect(page.getByRole('heading', { name: 'Options' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0);
});

test('creates, edits and deletes an alarm (browser -> backend -> SQLite -> back)', async ({
  page,
}) => {
  await page.goto('/');
  const title = `e2e alarm ${Date.now()}`;

  // Tomorrow, so the alarm is never "in the past" whatever the hour the test
  // runs at.
  await (await tomorrowInCalendar(page)).click();
  await page.getByRole('button', { name: '+ New alarm' }).click();
  await expect(page.getByRole('heading', { name: 'New alarm' })).toBeVisible();
  const create = page.getByRole('button', { name: 'Create', exact: true });
  await expect(create).toBeDisabled(); // no title yet
  await expect(page.getByText('Enter a title for the alarm.')).toBeVisible();
  await page.getByLabel('Title').fill(title);
  await page.getByLabel('Hour').selectOption('7');
  await page.getByLabel('Minute').selectOption('30');
  await create.click();
  await expect(page.getByText('Alarm created')).toBeVisible();
  const row = page.locator('.alarm-row', { hasText: title });
  await expect(row).toContainText('Tomorrow at 07:30');
  await expect(page.locator('.next-row', { hasText: title })).toBeVisible();

  // It is in the database: still there after a reload, on tomorrow's list.
  await page.reload();
  await (await tomorrowInCalendar(page)).click();
  await row.click();
  await expect(page.getByLabel('Title')).toHaveValue(title);

  // Edit: Save is enabled only once something changed.
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toBeDisabled();
  await page.getByLabel('Description').fill('Written by the e2e test');
  await save.click();
  await expect(page.getByText('Changes saved')).toBeVisible();

  // Delete asks first, then the alarm is gone.
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: 'Delete this alarm?' });
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByText('Alarm deleted')).toBeVisible();
  await expect(row).toHaveCount(0);
});

test('right-clicking a calendar day offers "+ New alarm" on that day', async ({ page }) => {
  const errors: Error[] = [];
  page.on('pageerror', (err) => errors.push(err));
  await page.goto('/');

  await (await tomorrowInCalendar(page)).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '+ New alarm' }).click();
  await expect(page.getByRole('heading', { name: 'New alarm' })).toBeVisible();
  await expect(page.getByLabel('Title')).toBeFocused();
  // The right-clicked day, not the selected one (today).
  await expect(page.locator('.date-trigger-label')).toContainText('Tomorrow');
  expect(errors).toEqual([]);
});

// "+ New alarm" opens a dialog with the editor's fields; the pane keeps editing
// existing alarms.
test('"+ New alarm" creates in a dialog; Esc and Cancel leave it safely', async ({ page }) => {
  await page.goto('/');
  const title = `e2e dialog ${Date.now()}`;
  const dialog = page.getByRole('dialog', { name: 'New alarm' });

  // Created from the dialog: it closes and the new alarm is the one selected in
  // the pane.
  await (await tomorrowInCalendar(page)).click();
  await page.getByRole('button', { name: '+ New alarm' }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Title')).toBeFocused();
  await dialog.getByLabel('Title').fill(title);
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('Alarm created')).toBeVisible();
  await expect(page.getByLabel('Title')).toHaveValue(title);

  // Esc while the date picker is open closes only the picker.
  await page.getByRole('button', { name: '+ New alarm' }).click();
  await dialog.locator('.date-trigger').click();
  await expect(page.locator('.date-popover')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.date-popover')).toHaveCount(0);
  await expect(dialog).toBeVisible();

  // Something typed: Esc asks first; discarding gives back the alarm selected
  // before.
  await dialog.getByLabel('Title').fill('never saved');
  await page.keyboard.press('Escape');
  const discard = page.getByRole('dialog', { name: 'Discard changes?' });
  await discard.getByRole('button', { name: 'Discard changes' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByLabel('Title')).toHaveValue(title);

  // Nothing typed: Cancel just closes.
  await page.getByRole('button', { name: '+ New alarm' }).click();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByLabel('Title')).toHaveValue(title);
});

test('a weekly alarm repeats on its weekdays', async ({ page }) => {
  await page.goto('/');
  const title = `e2e weekly ${Date.now()}`;
  // Starting on the 1st of next month, so its month has days left whatever the
  // date today.
  await (await dayInCalendar(page, nextMonthFirst())).click();
  await page.getByRole('button', { name: '+ New alarm' }).click();
  await page.getByLabel('Title').fill(title);
  await page.getByText('Weekly', { exact: true }).click();
  // The start day's weekday is checked already; add every other day too.
  for (const day of ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']) {
    const box = page.getByRole('checkbox', { name: day });
    if (!(await box.isChecked())) await box.check();
  }
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByText('Alarm created')).toBeVisible();
  // The calendar lands on the day it rings next (here its first day), with the
  // alarm selected there; the repeats show as separate occurrences in the Next
  // alarms list.
  await expect(page.locator('.alarm-row.selected', { hasText: title })).toHaveCount(1);
  await expect.poll(() => page.locator('.next-row', { hasText: title }).count()).toBeGreaterThan(1);
});

test('a fired alarm stays pending until it is acknowledged in the alarm window', async ({
  page,
  request,
}) => {
  // An alarm whose time has passed (e.g. while the computer was off).
  const title = `e2e missed ${Date.now()}`;
  const created = await request.post('/api/alarms?lang=en', {
    data: { title, description: 'Rings at once', triggerAt: Math.floor(Date.now() / 1000) - 600 },
  });
  expect(created.status()).toBe(201);
  const pending = async () =>
    (await (await request.get('/api/alarms/pending?lang=en')).json()).map((a: any) => a.title);
  expect(await pending()).toContain(title);

  // The alarm window lists it; Acknowledge is disarmed for 3 seconds, so a
  // stray click can't dismiss it the instant the window pops up.
  await page.goto('/alarm-window');
  const item = page.locator('.alarm-item', { hasText: title });
  await expect(item).toContainText('Rings at once');
  const ack = item.getByRole('button', { name: /^Acknowledge/ });
  await expect(ack).toBeDisabled();
  await expect(ack).toBeEnabled({ timeout: 5000 });
  await ack.click();
  await expect(item).toHaveCount(0);
  expect(await pending()).not.toContain(title);
});

test('a fired alarm can be deferred instead', async ({ page, request }) => {
  const title = `e2e defer ${Date.now()}`;
  await request.post('/api/alarms?lang=en', {
    data: { title, triggerAt: Math.floor(Date.now() / 1000) - 60 },
  });
  await page.goto('/alarm-window');
  const item = page.locator('.alarm-item', { hasText: title });
  await item.locator('select').first().selectOption('10');
  // Acknowledge is blocked while a defer time is picked: the choice is
  // explicit.
  await expect(item.getByRole('button', { name: /^Acknowledge/ })).toBeDisabled();
  await item.getByRole('button', { name: 'Defer...' }).click();
  await expect(item).toHaveCount(0);
  const rows = await (await request.get('/api/alarms/pending?lang=en')).json();
  expect(rows.map((a: any) => a.title)).not.toContain(title);
});

test('an open alarm deferred elsewhere: the form takes the new time, keeps unsaved edits', async ({
  page,
  request,
}) => {
  const title = `e2e rebase ${Date.now()}`;
  const [y, m, d] = appDay(1).split('-').map(Number);
  // Tomorrow 18:10 in the app's zone (the runner shares it): built through the
  // zone's own offset.
  const local = Date.UTC(y, m - 1, d, 18, 10) / 1000;
  const offset =
    (Date.parse(new Date(local * 1000).toLocaleString('en-US', { timeZone: APP_ZONE })) -
      Date.parse(new Date(local * 1000).toLocaleString('en-US', { timeZone: 'UTC' }))) /
    1000;
  const created = await (
    await request.post('/api/alarms?lang=en', { data: { title, triggerAt: local - offset } })
  ).json();

  await page.goto('/');
  await (await tomorrowInCalendar(page)).click();
  await page.locator('.alarm-row', { hasText: title }).click();
  await expect(page.getByLabel('Title')).toHaveValue(title);
  await expect(page.getByLabel('Hour')).toHaveValue('18');
  await page.getByLabel('Description').fill('Typed before the defer');

  // Deferred in the alarm window (here through its API), then the page's
  // refresh (the main process's pending push in the app; the window's focus
  // here).
  await request.post(`/api/alarms/${created.id}/defer?lang=en`, { data: { seconds: 7200 } });
  const far = Math.floor(Date.now() / 1000) + 10 * 86_400;
  const rows = await (await request.get(`/api/alarms?lang=en&start=0&end=${far}`)).json();
  const moved = rows.find((a: any) => a.id === created.id);
  const [hour, minute] = new Intl.DateTimeFormat('en-GB', {
    timeZone: APP_ZONE,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .format(new Date(moved.triggerAt * 1000))
    .split(':')
    .map(Number);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));

  await expect(page.getByLabel('Hour')).toHaveValue(String(hour));
  await expect(page.getByLabel('Minute')).toHaveValue(String(minute));
  await expect(page.getByLabel('Description')).toHaveValue('Typed before the defer');
  await expect(page.getByLabel('Title')).toHaveValue(title);

  // Saving keeps the deferred time - the old 18:10 does not come back.
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Changes saved')).toBeVisible();
  const after = await (await request.get(`/api/alarms?lang=en&start=0&end=${far}`)).json();
  const saved = after.find((a: any) => a.id === created.id);
  expect(saved.triggerAt).toBe(moved.triggerAt);
  expect(saved.description).toBe('Typed before the defer');
});

test('the alarms API refuses an alarm without a title', async ({ request }) => {
  const res = await request.post('/api/alarms?lang=en', {
    data: { title: '  ', triggerAt: Math.floor(Date.now() / 1000) + 3600 },
  });
  expect(res.status()).toBe(400);
  expect((await res.json()).message).toBe('Enter a title for the alarm.');
});

test('switches the interface to French and back', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('button', { name: 'Language', exact: true }).click();
  await dialog.getByText('Français').click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Alarmes', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Prochaines alarmes' })).toBeVisible();

  await page.getByRole('button', { name: 'Paramètres', exact: true }).click();
  const fr = page.getByRole('dialog', { name: 'Paramètres' });
  await fr.getByRole('button', { name: 'Langue', exact: true }).click();
  await fr.getByText('English').click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Alarms', exact: true })).toBeVisible();
});

// Settings > General > Date and time: the first day of the week (Sunday by
// default), live and kept across a reload.
test('Settings > General sets the first day of the week', async ({ page }) => {
  await page.goto('/');
  const firstWeekday = page.locator('.left-calendar .cal-weekday').first();
  await expect(firstWeekday).toHaveText('Su');

  const pick = async (day: string) => {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    await dialog.getByRole('button', { name: 'General', exact: true }).click();
    await dialog.getByRole('radio', { name: day, exact: true }).check();
    await page.keyboard.press('Escape');
  };

  await pick('Monday');
  await expect(firstWeekday).toHaveText('Mo');
  await page.reload();
  await expect(firstWeekday).toHaveText('Mo');

  await pick('Sunday');
  await expect(firstWeekday).toHaveText('Su');
});

// The window's close button never quits silently: the page asks (keep running /
// exit / cancel).
// A stub stands in for the preload bridge, so the test can press the close
// button the main process would forward, and see which answer reached it.
test('closing the window asks: keep running in the background, or exit', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as any;
    w.__calls = [];
    w.tweakable = {
      platform: 'linux',
      exit: {
        onRequestClose: (cb: () => void) => (w.__close = cb),
        onRequestExit: () => {},
        hide: async () => w.__calls.push('hide'),
        quit: async () => w.__calls.push('quit'),
      },
    };
  });
  await page.goto('/');
  await page.waitForFunction(() => typeof (window as any).__close === 'function');
  await page.evaluate(() => (window as any).__close());
  const dialog = page.getByRole('dialog', { name: 'Close Tweakable Alarms?' });
  await expect(dialog).toBeVisible();
  // The safe choice has the focus: Enter keeps the app running.
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);

  await page.evaluate(() => (window as any).__close());
  await dialog.getByRole('button', { name: 'Exit', exact: true }).click();
  expect(await page.evaluate(() => (window as any).__calls)).toEqual(['hide', 'quit']);
});

// Settings > General > Default close behavior: Ask (the default) or Keep
// running in the background, stored by the main process (stubbed here) - and no
// "exit" choice.
test('Settings > General sets the default close behavior', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as any;
    w.__behavior = 'ask';
    w.tweakable = {
      platform: 'linux',
      exit: {
        onRequestClose: () => {},
        onRequestExit: () => {},
        getCloseBehavior: async () => w.__behavior,
        setCloseBehavior: async (v: string) => (w.__behavior = v),
      },
    };
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog.getByRole('heading', { name: 'Default close behavior' })).toBeVisible();
  const ask = dialog.getByRole('radio', { name: 'Ask' });
  const background = dialog.getByRole('radio', { name: 'Keep running in the background' });
  await expect(ask).toBeChecked();
  await background.check();
  await expect.poll(() => page.evaluate(() => (window as any).__behavior)).toBe('background');
  // Only these two close choices: there is no "Exit" one. (General has other
  // radios too - the first day of the week.)
  await expect(dialog.locator('input[name="close-behavior"]')).toHaveCount(2);
});

// Settings > Open with: the file types the app declares (its manifest, through
// the main process's window.tweakable.info) and a request pre-filled in the
// Assistant. A stub stands in for the preload.
test('Settings > Open with lists the declared file types and pre-fills a request', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const w = window as any;
    w.__summoned = [];
    w.tweakable = {
      platform: 'linux',
      info: async () => ({ name: 'Tweakable Alarms', fileExtensions: ['ics'] }),
      assistant: { summon: async (text?: string) => w.__summoned.push(text ?? '') },
    };
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('button', { name: 'Open with', exact: true }).click();
  await expect(dialog.getByRole('listitem')).toHaveText(['.ics']);
  await expect(dialog).toContainText('Open With > Other Application > this app.');

  await dialog.getByRole('button', { name: 'Ask the Assistant for a new file type' }).click();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__summoned)).toEqual([
    'Make this app open these files from my file manager: ',
  ]);
});

// Settings > General > Time zone: this computer's by default; a pick is saved
// by the backend, which re-times the repeating alarms, and the window reloads
// in the new zone.
test('Settings > General picks the time zone, then follows this computer again', async ({
  page,
  request,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  const picker = dialog.getByLabel('Time zone', { exact: true });
  await expect(picker).toHaveValue('');
  await expect(picker.locator('option').first()).toHaveText(/^This computer's \(.+\)$/);

  await picker.selectOption('Pacific/Kiritimati');
  await expect(page.getByRole('dialog', { name: 'Settings' })).toHaveCount(0); // reloaded
  await expect
    .poll(async () => (await (await request.get('/api/settings/timezone')).json()).effective)
    .toBe('Pacific/Kiritimati');

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(picker).toHaveValue('Pacific/Kiritimati');
  await picker.selectOption('');
  await expect
    .poll(async () => (await (await request.get('/api/settings/timezone')).json()).setting)
    .toBe('');
});
