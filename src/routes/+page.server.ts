// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// +page.server.ts - server-side load for the home page.
//
// Reads what the first render needs from the app's own database on the SERVER -
// the saved UI layout (pane sizes + the editor zoom) and whether the first-
// launch start-at-login notice was already seen - so the page arrives complete
// (no flash, no client round-trip). This is also why the layout persists across
// launches: the DB is stable, unlike localStorage (keyed by the loopback
// origin, which changes every launch). The alarms themselves are fetched by the
// page (they follow the calendar).
//==============================================================================

import { ContextServer } from '$lib/server/context';
import { getLayout, getWelcomeSeen } from '$lib/server/settings/settingsService';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => {
  const context = ContextServer.createBasic();
  return {
    layout: await getLayout(context),
    welcomeSeen: await getWelcomeSeen(context),
  };
};
