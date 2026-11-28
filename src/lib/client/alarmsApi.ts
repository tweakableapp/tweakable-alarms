// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// alarmsApi.ts - the front-end's calls to the app's own backend for alarms
// (/api/alarms).
//
// Plain fetch() over HTTP - the app is a real web app talking to its own Node
// backend. Every call sends the app's current language (?lang=) so server-side
// messages come back localized, and throws an Error carrying the server's
// message when a call fails.
//==============================================================================

import type { Alarm, AlarmInput } from '$lib/common/alarms';

async function call<T>(lang: string, path: string, init?: RequestInit, query = ''): Promise<T> {
  const res = await fetch(`/api/alarms${path}?lang=${lang}${query}`, {
    ...init,
    headers: init?.body ? { 'content-type': 'application/json' } : undefined,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.message || `HTTP ${res.status}`);
  }
  return res.json();
}

export const alarmsApi = {
  /**
   * The alarms whose instant is in [start, end) (unix seconds).
   */
  inRange: (lang: string, start: number, end: number) =>
    call<Alarm[]>(lang, '', undefined, `&start=${start}&end=${end}`),
  recurring: (lang: string) => call<Alarm[]>(lang, '/recurring'),
  pending: (lang: string) => call<Alarm[]>(lang, '/pending'),
  create: (lang: string, input: AlarmInput) =>
    call<Alarm>(lang, '', { method: 'POST', body: JSON.stringify(input) }),
  update: (lang: string, id: number, input: AlarmInput) =>
    call<Alarm>(lang, `/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
  remove: (lang: string, id: number) => call<{ ok: true }>(lang, `/${id}`, { method: 'DELETE' }),
  /**
   * Stop a ringing alarm (a recurring one advances to its next occurrence).
   */
  acknowledge: (lang: string, id: number) => call<Alarm>(lang, `/${id}/ack`, { method: 'POST' }),
  /**
   * Ring again `seconds` from now.
   */
  defer: (lang: string, id: number, seconds: number) =>
    call<{ ok: true }>(lang, `/${id}/defer`, { method: 'POST', body: JSON.stringify({ seconds }) }),
};
