// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license

import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

/**
 * electron/autostart.cjs loads only Node built-ins at the top, so its pure
 * helpers run in the unit tests.
 */
const require = createRequire(import.meta.url);
const { coreExe } = require('../../../electron/autostart.cjs') as {
  coreExe: (proc: { argv: string[]; execPath: string; defaultApp?: boolean }) => string | null;
};

const CORE = '/opt/tweakable/tweakable-desktop';
const DIST = '--run-app-dist=/home/u/.config/tweakable-desktop/apps/tweakable-alarms/dist';

describe('coreExe (the installed core a login entry / the watchdog can run)', () => {
  it('is the core binary when an installed (packaged) core runs the app', () => {
    expect(coreExe({ argv: [CORE, DIST, '--tweakable-app-channel'], execPath: CORE })).toBe(CORE);
  });

  it('is null for a development core (a bare Electron given the core source first)', () => {
    const electron = '/repo/core/node_modules/electron/dist/electron';
    expect(
      coreExe({
        argv: [electron, '/repo/core', DIST, '--tweakable-app-channel'],
        execPath: electron,
        defaultApp: true,
      }),
    ).toBeNull();
  });

  it("is null for the Assistant's throwaway repro copy", () => {
    expect(coreExe({ argv: [CORE, DIST, '--repro-driver'], execPath: CORE })).toBeNull();
  });

  it('is null when the app was not started through a core', () => {
    expect(
      coreExe({ argv: ['/usr/bin/electron', '/some/dist'], execPath: '/usr/bin/electron' }),
    ).toBeNull();
  });
});
