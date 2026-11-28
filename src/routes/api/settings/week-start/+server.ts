// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// /api/settings/week-start - read + save the calendar's first day of the week
// (Settings > General > Date and time).
//
// GET / PUT { weekStart }: 0 = Sunday, 1 = Monday. The layout seeds it on the
// server (+layout.server.ts); the Settings modal PUTs here and updates the
// calendars live (weekStart.svelte.ts).
//==============================================================================

import { error, json } from '@sveltejs/kit';
import { ContextServer } from '$lib/server/context';
import { getWeekStart, saveWeekStart } from '$lib/server/settings/settingsService';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async () => {
  return json({ weekStart: await getWeekStart(ContextServer.createBasic()) });
};

export const PUT: RequestHandler = async ({ request }) => {
  const body = await request.json().catch(() => null);
  try {
    const weekStart = await saveWeekStart(ContextServer.createBasic(), body?.weekStart);
    return json({ weekStart });
  } catch (err) {
    throw error(400, err instanceof Error ? err.message : 'Bad request');
  }
};
