// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// appName.ts - the app's display name for UI text: the manifest's `name`
// (tweakable.json), which the main process hands the preload
// (window.tweakable.appName, the same value the titlebar shows). Use it instead
// of writing the name out, so renaming the app in tweakable.json renames it
// everywhere. A plain browser (the e2e tests) has no bridge: it gets the
// fallback.
//==============================================================================

export const APP_NAME_FALLBACK = 'Tweakable Alarms';

export function appName(): string {
  return (typeof window !== 'undefined' && window.tweakable?.appName) || APP_NAME_FALLBACK;
}
