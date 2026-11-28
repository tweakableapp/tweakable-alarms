// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// /api/alarms/recurring - every recurring alarm (the UI expands each rule into
// the viewed day/month).
//==============================================================================

import { json } from '@sveltejs/kit';
import { ContextServer } from '$lib/server/context';
import { listRecurringAlarms } from '$lib/server/alarms/alarmsService';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url }) => {
  return json(
    await listRecurringAlarms(ContextServer.createBasic(url.searchParams.get('lang') ?? 'en')),
  );
};
