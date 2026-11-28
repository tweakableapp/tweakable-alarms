// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// hooks.server.ts - the backend's startup.
//
// init runs once when the server starts, before the first request: it makes the
// app's time zone (the one picked in Settings > General > Time zone, else this
// computer's) the zone every alarm time is read and written in on the server
// (common/tz.ts), and re-times the recurring alarms if that zone changed since
// the last launch (settingsService.applyTimezone).
//==============================================================================

import type { ServerInit } from '@sveltejs/kit';
import { ContextServer } from '$lib/server/context';
import { applyTimezone } from '$lib/server/settings/settingsService';
import { setAppTz, systemTz } from '$lib/common/tz';

export const init: ServerInit = async () => {
  try {
    await applyTimezone(ContextServer.createBasic());
  } catch (err) {
    // Never keep the backend from starting: alarms still ring, in this
    // computer's zone.
    console.error('[alarms] time zone setup failed:', err instanceof Error ? err.message : err);
    setAppTz(systemTz());
  }
};
