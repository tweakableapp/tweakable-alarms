// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// /api/alarms/[id]/defer - ring this alarm again { seconds } from now (see
// deferAlarm).
//==============================================================================

import { error, json } from '@sveltejs/kit';
import { ContextServer } from '$lib/server/context';
import { deferAlarm } from '$lib/server/alarms/alarmsService';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ params, url, request }) => {
  const body = await request.json().catch(() => ({}));
  try {
    const context = ContextServer.createBasic(url.searchParams.get('lang') ?? 'en');
    await deferAlarm(context, params.id, body?.seconds);
    return json({ ok: true });
  } catch (err) {
    throw error(400, err instanceof Error ? err.message : 'Bad request');
  }
};
