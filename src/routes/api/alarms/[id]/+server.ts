// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// /api/alarms/[id] - save an edit (PATCH) or delete (DELETE) one alarm.
//==============================================================================

import { error, json } from '@sveltejs/kit';
import { ContextServer } from '$lib/server/context';
import { removeAlarm, updateAlarm } from '$lib/server/alarms/alarmsService';
import type { RequestHandler } from './$types';

function contextFrom(url: URL) {
  return ContextServer.createBasic(url.searchParams.get('lang') ?? 'en');
}

export const PATCH: RequestHandler = async ({ params, url, request }) => {
  const body = await request.json().catch(() => ({}));
  try {
    return json(await updateAlarm(contextFrom(url), params.id, body));
  } catch (err) {
    throw error(400, err instanceof Error ? err.message : 'Bad request');
  }
};

export const DELETE: RequestHandler = async ({ params, url }) => {
  try {
    await removeAlarm(contextFrom(url), params.id);
    return json({ ok: true });
  } catch (err) {
    throw error(400, err instanceof Error ? err.message : 'Bad request');
  }
};
