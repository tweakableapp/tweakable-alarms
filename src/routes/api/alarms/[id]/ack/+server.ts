// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// /api/alarms/[id]/ack - acknowledge a ringing alarm (a recurring one advances
// to its next occurrence). Besides a delete or a defer, the ONLY way to stop a
// pending alarm ringing.
//==============================================================================

import { error, json } from '@sveltejs/kit';
import { ContextServer } from '$lib/server/context';
import { acknowledgeAlarmById } from '$lib/server/alarms/alarmsService';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ params, url }) => {
  try {
    const context = ContextServer.createBasic(url.searchParams.get('lang') ?? 'en');
    return json(await acknowledgeAlarmById(context, params.id));
  } catch (err) {
    throw error(400, err instanceof Error ? err.message : 'Bad request');
  }
};
