// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// /api/settings/timezone - read + save the app's time zone (Settings > General
// > Time zone).
//
// GET: { setting ('' = follow this computer), effective, system }. PUT {
// timezone } saves the pick ('' = follow this computer) and applies it at
// once - the recurring alarms are re-timed - then the Settings modal reloads
// the window so every screen reads the new zone.
//==============================================================================

import { error, json } from '@sveltejs/kit';
import { ContextServer } from '$lib/server/context';
import { getTimezoneState, saveTimezone } from '$lib/server/settings/settingsService';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async () => {
  return json(await getTimezoneState(ContextServer.createBasic()));
};

export const PUT: RequestHandler = async ({ request, url }) => {
  const body = await request.json().catch(() => null);
  try {
    const context = ContextServer.createBasic(url.searchParams.get('lang') ?? 'en');
    return json(await saveTimezone(context, body?.timezone));
  } catch (err) {
    throw error(400, err instanceof Error ? err.message : 'Bad request');
  }
};
