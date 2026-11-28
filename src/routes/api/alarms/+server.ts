// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// /api/alarms - list the alarms of a window ([start, end) in unix seconds) +
// create one.
//
// The front-end calls these over ordinary HTTP (fetch, through
// src/lib/client/alarmsApi.ts). Each request builds a fresh ContextServer (the
// "pass context first" pattern); the language comes from the ?lang query the
// client sends, so validation messages come back localized.
//==============================================================================

import { error, json } from '@sveltejs/kit';
import { ContextServer } from '$lib/server/context';
import { createAlarm, listAlarmsInRange } from '$lib/server/alarms/alarmsService';
import type { RequestHandler } from './$types';

function contextFrom(url: URL) {
  return ContextServer.createBasic(url.searchParams.get('lang') ?? 'en');
}

export const GET: RequestHandler = async ({ url }) => {
  try {
    return json(
      await listAlarmsInRange(
        contextFrom(url),
        url.searchParams.get('start'),
        url.searchParams.get('end'),
      ),
    );
  } catch (err) {
    throw error(400, err instanceof Error ? err.message : 'Bad request');
  }
};

export const POST: RequestHandler = async ({ url, request }) => {
  const body = await request.json().catch(() => ({}));
  try {
    return json(await createAlarm(contextFrom(url), body), { status: 201 });
  } catch (err) {
    throw error(400, err instanceof Error ? err.message : 'Bad request');
  }
};
