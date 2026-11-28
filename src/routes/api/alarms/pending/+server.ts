// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// /api/alarms/pending - the fired-and-unacknowledged alarms, by the server
// clock.
//
// Polled every second by the app's main process (electron/alarms.cjs - the
// firing authority: it rings, opens the alarm window and shows the tray when a
// NEW one appears) and read by the alarm window itself. See alarmsService.ts
// for the never-miss guarantee this query is.
//==============================================================================

import { json } from '@sveltejs/kit';
import { ContextServer } from '$lib/server/context';
import { listPendingAlarms } from '$lib/server/alarms/alarmsService';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url }) => {
  return json(
    await listPendingAlarms(ContextServer.createBasic(url.searchParams.get('lang') ?? 'en')),
  );
};
