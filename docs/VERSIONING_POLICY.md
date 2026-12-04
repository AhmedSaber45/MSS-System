# AS System Versioning Policy

## 1. Separation of Visible and Internal Versions

AS System maintains two independent version concepts:

- **`APP_VERSION`** (`src/config/appVersion.ts`): The **user-visible** application version displayed in the UI (Sidebar, About/Contact modal, Settings modal, exports, and backups).
- **`TAURI_INTERNAL_VERSION`** (`src/config/appVersion.ts`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`): The **internal** SemVer version used by the Tauri updater (`tauri-plugin-updater`) and `latest.json` to compare installed clients against published releases.

## 2. Rules for Future Releases

1. **Monotonic Internal Version**: `TAURI_INTERNAL_VERSION` MUST always be **strictly greater** (under SemVer) than the previous published internal version.
2. **Never Downgrade or Reuse**: Never publish a `latest.json` manifest whose `version` is lower than or equal to the installed internal version.
3. **Hotfix Releases**: When publishing a hotfix without changing the user-visible version, keep `APP_VERSION` unchanged and increment `TAURI_INTERNAL_VERSION` (e.g., `1.1.9` visible / `1.1.10` internal).
4. **Standard Releases**: When publishing a new feature/public release, both `APP_VERSION` and `TAURI_INTERNAL_VERSION` may advance together, provided the new `TAURI_INTERNAL_VERSION` is strictly greater than the previous internal version.

## 3. Version Progression Example

| Release | Visible Version (`APP_VERSION`) | Internal Updater Version (`TAURI_INTERNAL_VERSION`) |
|---|---|---|
| Base release | `1.1.9` | `1.1.9` |
| Hotfix | `1.1.9` | `1.1.10` |
| Next planned public release | `1.2.0` | `1.2.0` |

`1.2.0 > 1.1.10` under SemVer, so clients running the `1.1.10` hotfix will cleanly accept `1.2.0`.
