// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license

import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

/**
 * electron/watchdog.cjs loads only Node built-ins (and autostart.cjs) at the
 * top, so its pure helpers run in the unit tests.
 */
const require = createRequire(import.meta.url);
type T = (en: string, fr: string, de: string, es: string, ja: string) => string;
const { watchdogName, taskDescription } = require('../../../electron/watchdog.cjs') as {
  watchdogName: (t: T, appName: string) => string;
  taskDescription: (t: T, appName: string) => string;
};

/**
 * main.cjs's t() with the app in Japanese.
 */
const ja: T = (_en, _fr, _de, _es, text) => text;

describe('the watchdog names the OS shows, in the app language', () => {
  it('names the macOS login item in Japanese', () => {
    expect(watchdogName(ja, 'Tweakable Alarms')).toBe('Tweakable Alarmsの監視');
  });

  it('starts the Windows task description with that name, Japanese colon', () => {
    expect(taskDescription(ja, 'Tweakable Alarms')).toMatch(/^Tweakable Alarmsの監視：/);
  });
});
