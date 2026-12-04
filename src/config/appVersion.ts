/** User-visible application version displayed across the UI. */
export const APP_VERSION = '1.1.9';

/**
 * Internal Tauri updater version (must match `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`).
 * Kept independent from `APP_VERSION` so hotfixes can increment the updater version without changing
 * the user-visible version. Must always be strictly greater than the previous internal version.
 */
export const TAURI_INTERNAL_VERSION = '1.1.10';

export const APP_NAME = 'AS System';
export const FULL_APP_VERSION = `${APP_NAME} v${APP_VERSION}`;
