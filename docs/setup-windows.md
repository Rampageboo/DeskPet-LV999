# Windows bootstrap

DeskPet LV999 starts in the tray with a desktop companion. The console opens on demand. Closing it releases the WebView unless it holds a draft, open dialog or pending approval. Quit from the pet or tray to stop the application and its helper processes. The Notion management backend can sleep independently of the pet and external MCP clients. See [content and native-client acceptance](qa/2026-11-19-m1-content.md) for earlier test-workspace coverage. Do not use Vibecode or Honour for tests.

## Build and run

Development needs Node **26.13.1**, npm 11+, Rust with the MSVC target, Visual Studio C++ Build Tools, WebView2 and a .NET SDK capable of publishing the self-contained net8.0 LocalShelf host. The installer bundles both runtimes.

```powershell
npm ci
npm test
npm run build:bundle
npm run test:smoke
npm run test:shelf
npm run test:desktop
npm run desktop
```

`npm run dev` alone serves the frontend without native IPC. Use `npm run desktop` for the working desktop application. The desktop smoke test builds a separate native executable using a random QA identifier and a temporary file shelf. It verifies the pet menu, console navigation, settings, battery and shelf controls, and backend recovery without connecting a Notion workspace. The QA target is separate from release output by default. `scripts/tauri.mjs` also recognizes an isolated `.tools/cargo` + `.tools/rustup` toolchain without changing the machine's PATH.

```powershell
npm run package:desktop
```

The Windows installer is written to `apps/desktop/src-tauri/target/release/bundle/nsis/`. Resource preparation downloads official Node `v26.13.1` for Windows x64, checks its SHA-256 against the reviewed source pin and official distribution manifest, stages its license/notices and the bundled backend, and fails on any mismatch. Verified runtime/license files are reused on subsequent builds. Node is launched by absolute resource path with `NODE_OPTIONS` and `NODE_PATH` removed. The app uses Windows system PowerShell for Credential Manager. No PowerShell 7 installation is needed.

If you edit the built-in artwork in `Creature.tsx` or `Friends.tsx`, run `node scripts/render-companion.mjs` on a machine with Edge to rebuild the transparent poses in `assets/companion/`. Include these PNGs in the source checkout. Normal builds use them directly. Keep private packs in the user's local pets folder.

The application and notification area use separate vector drawings in `assets/companion/mark.svg` and `assets/companion/tray.svg`. Run `node scripts/render-icons.mjs` with Edge to refresh the multi-resolution Windows icon, tray PNG and menu glyphs. Commit the generated files under `apps/desktop/src-tauri/icons/` with the source artwork.

Application identifier: `com.rampageboo.lv999`. Default program directory: `%LOCALAPPDATA%\com.rampageboo.lv999\app`. User state: `%LOCALAPPDATA%\com.rampageboo.lv999\registry.db` (SQLite WAL). The old `%LOCALAPPDATA%\LV999` directory and its updater are never opened. The custom NSIS template also isolates uninstall keys, shortcuts and autostart cleanup, disables legacy WiX discovery, and removes the data-deletion checkbox. Uninstall keeps user state and vault credentials. Do not delete the registry/vault to troubleshoot without first saving any needed local configuration.

## Notion service lifetime

A new profile starts the management backend on demand. Opening the overview, pet controls or ordinary settings does not require Notion. Use **读取状态** on the overview, **读取诊断** in settings, or open a Notion page. Existing profiles still refresh the managed launcher and recover interrupted application updates at login. Leaving Notion permits the management process to stop after 12 seconds of inactivity, checked every five seconds. Hidden Notion drafts have a five-minute grace period. Active authorizations and updater work keep the process available. External MCP processes have a separate lifetime.

## Connect and verify in the GUI

1. Create the target Workspace in Notion and share its intended project root with the connection. Workspace creation is a manual Notion action; LV999 does not create Workspaces. The two existing test connections remain separate from production targets.
2. Open DeskPet → 工作区 → **使用令牌连接**, choose **正式** or **测试**, optionally enter a display name and paste the Internal Connection token in the masked field. Production enrollment requires the exact expected Notion Workspace name. Do not paste tokens into chat. No Workspace ID needs to be entered manually.
3. Select **验证并连接**. The backend discovers the real identity, checks the expected production name, rejects protected source identities before any page access, checks read access, then saves and reads back the credential in Windows Credential Manager. Production starts read-only. The token field clears immediately. Cancel/Escape discards unsubmitted input; saving disables dismissal and duplicate submission.
4. Success shows the display name, actual Notion name/ID, verification time and search sample. Zero returned objects triggers a sharing/indexing warning. It does not prove a root page is shared or that the whole workspace is empty. Repeat for the second workspace.
5. Use **验证连接** to read the saved credential and repeat identity/read-access checks. Stored configuration alone is not connectivity evidence; the displayed timestamp is the last completed verification, not continuous monitoring.
6. Use **重新授权** on an existing row to replace an expired/revoked token. The target ID is fixed. A token from another workspace is rejected before content access, and the current credential/verification is preserved if replacement validation fails. Connecting the same ID again returns `WORKSPACE_EXISTS` rather than silently replacing it.

Tokens persist only in Windows Credential Manager under `com.rampageboo.lv999/notion/<workspace-id>`. They are never returned in GUI/MCP snapshots or put in React state, browser local/session storage, SQLite or command arguments. If validation fails, re-enter a token to retry. A caught local save failure restores the previous credential (or removes the new one) and checks that restoration; an unconfirmed restoration is reported as `CREDENTIAL_STATE_UNCERTAIN`. A connection-save lock may remain for up to three minutes after a crash. Restart and refresh after an unknown backend result before retrying. Full crash recovery is an M2 gate.

`AUTH_REQUIRED` means missing/expired/revoked credentials. `FORBIDDEN` means Notion returned 403; check capabilities and sharing. `NOT_FOUND_OR_NOT_SHARED` means 404 and cannot distinguish missing from inaccessible objects. `WORKSPACE_MISMATCH` never falls back to another credential and reauthorization cannot change environments. `PROTECTED_WORKSPACE` blocks Vibecode/Honour before page access; an encountered protected ID stays blocked after renaming. The production classification never grants access to these sources.

Real test-Workspace verification is recorded in the M1 acceptance report. The repeatable native integration test replaces Notion HTTP only in a disposable application copy, exercises real IPC/SQLite/vault operations with generated credentials, and cleans them afterwards:

```powershell
npm run test:workspace-gui
```

## Browse pages and map a project

1. In Workspaces, choose **浏览共享页面** on one exact test connection. Search page titles, load more batches, or refresh. The list is a search index of accessible pages, not a full inventory. Duplicate results are merged by ID. Missing/partial objects are reported instead of silently described as complete.
2. Choose **核对页面** to verify a listed page, or paste a page ID / `https://www.notion.so/...` link into **页面链接或 ID**. No external URL is fetched. Inspection shows metadata and the exact workspace/page IDs; this does not load a full page tree or edit its content. A 404 means missing or not shared with this particular connection.
3. On 项目路由, choose **绑定项目**, enter a stable project key and display name, select a workspace, inspect a page and choose **设为项目根页面**. Root pages must be active ordinary pages (top-level or child pages). Database records, archived/trashed pages and unsupported parent types are visible for diagnosis but cannot be chosen as roots.
4. Review **目标位置**, then **保存路由**. The backend re-reads the exact page before committing local configuration. It does not create/move/edit Notion content. Selecting a different workspace clears the old root; page titles never substitute for IDs.
5. Use **编辑路由** to change the name or target under the same immutable key. A changed revision returns `ROUTE_CONFLICT`; cancel, refresh and reopen rather than overwriting the other editor. **搜索项目路由** searches locally. **验证路由** revalidates the saved workspace identity and root, while the list's Saved validation time remains historical.
6. Distinct keys can share a project name, but **验证名称** returns `AMBIGUOUS_TARGET` for duplicates without reading a credential. Resolve by exact key instead. A route is configuration, not content-write authorization or a migration finalization receipt.

The read-only MCP tools `list_projects` and `resolve_project` expose the same backend. Developer CLI equivalents (substitute only local runtime values) are:

```powershell
npm run cli -- projects
npm run cli -- resolve --project-key $testProjectKey
npm run cli -- map --project-key $testProjectKey --name $testProjectName --workspace-id $testWorkspaceId --root-page-id $testRootPageId --expected-revision 0
```

Use the currently saved revision when editing; revision `0` creates a new key. Native routing verification uses the same isolated harness as Workspace tests, with simulated Notion HTTP and real local persistence/vault operations:

```powershell
npm run test:routing-gui
```

Real two-workspace route/permission acceptance is still pending. Do not put workspace, page or data-source IDs in public docs or fixtures. The Content page supports scoped page, record, block, file and database operations. Removing connections or executing migrations is outside this UI.

## Project backups and content

A verified shared page offers **打开此页** and, for eligible targets, **用此页绑定项目**. The old Migration destination now opens 项目路由. Projects with a registered capture show their most recent **加密备份** under the route. Search by project, workspace, page ID or checksum. The filter **仅备份目标变更** highlights changed routes. Existing encrypted files and snapshot IDs are retained. This is a read-only review, never an execution command.

On 内容, choose one workspace or project. Multiple workspaces have no implicit first selection. A project opens the stored root page. Shared-page browsing is workspace-wide, while project writes are limited to that root and its descendants. A changed revision invalidates the editing target. Database record fields have a separate draft. Under **审批与结果**, only destructive requests require approval. **核对原请求** checks the existing retry key and can repeat readback without sending another content write.

## One OAuth app, multiple Workspaces

This flow requires a successful build of the changed native host. In Notion's Developer portal create one public OAuth connection with the intended installation scope, and register exactly `http://localhost:8765/oauth/notion/callback`. Its development Workspace is not the only Workspace it can authorize when its scope permits others. Workspaces themselves are still created manually in Notion.

In 工作区 → **通过 Notion 授权**, enter the app's client ID/secret locally and save. The secret field clears and the secret goes only to Windows Credential Manager. Choose the environment; for a production target, enter the exact expected Notion name. Authorize only that target's intended project root in Notion. The callback verifies identity/name and a read-only search before saving a separate vault entry. The group becomes available automatically. Repeat with the same OAuth app for each target. The app's Notion capability grant and LV999's local read-only/write policy are distinct: default local read-only does not narrow the app's OAuth capabilities.

Start each authorization from LV999; a copied Developer portal URL without LV999's current state cannot complete the callback. The listener opens only while authorizing, is loopback-only and expires after ten minutes. Cancel closes it. If port 8765 is occupied, authorization stops with a clear error rather than killing its owner. Keep LV999 open through exchange/verification; the result appears there, not in the callback page.

**重新授权** on an OAuth Workspace enforces that exact target. **刷新 OAuth 令牌** explicitly rotates its saved access/refresh pair and rechecks identity/read access; no automatic token-grant retry is performed. Revoked/unrefreshable credentials require Reauthorize. If remote refresh succeeded but local persistence is uncertain, reauthorize rather than retrying a possibly consumed refresh token. Access/refresh tokens and their authoritative identity evidence share one atomic vault blob; SQLite stores no secrets. A changed OAuth app setting does not replace existing Workspace credentials or erase the earlier per-client secret.

For a Workspace already connected with an Internal Connection, choose **改用 OAuth** on its card. The existing credential, display name and group history are retained until the same Workspace passes OAuth identity/read validation. This changes the connection method without creating a duplicate Workspace group.

Automated OAuth tests use scripted responses and generated vault secrets. Separate real consent/token exchange, page access and two-Workspace denial checks passed with the Owner's test spaces on 2026-11-19; real refresh/revocation remains a separate gate. [Notion's public connection guide](https://developers.notion.com/guides/connections-and-tokens/public-integrations/overview) explains the multi-Workspace scope; [authorization](https://developers.notion.com/guides/authorization/overview) describes state/code exchange and refresh.

## Project message boards — no automatic turns

Each project can have one ordinary `留言板` child page under its mapped root. Open it in Notion to leave a note, or manually ask Claude Code/Codex to read and reply through MCP. Messages never start a model turn by themselves.

Expand 项目留言板 in 项目路由 for **在 Notion 创建留言板**, **复制留言板链接** and **暂停追加**. In AI Clients, choose **仅使用项目留言板**, select the project keys, generate/review/apply the LV999 entry, then restart/reload the native client. This profile has exactly three tools: `list_message_boards`, `read_message_board`, `post_message_board`. It grants read/append on those registered pages, with no general page edit/delete tools. Other production content keeps its global read-only policy. Existing full Notion profiles remain an advanced separate option.

For example, ask the client: “读取 NX 留言板；如果需要回复，请追加一条留言。” Posting requires a UUID retry key; repeat the same key/body after a busy or uncertain response and never invent a new key after an unknown outcome. Reading a long board may require pagination. The sender label is the configured connection role; timestamps are ISO UTC. Test/check messages are labelled as checks, not model replies. See [acceptance](qa/2026-11-19-message-boards.md).

## AI Clients

1. Open AI 客户端, choose Claude Code or Codex, and click **重新检测** to repeat discovery. CLI version/path and the known user configuration path are detected. Only the LV999 entry's state is returned; other server settings/secrets are not displayed. Project/managed scopes are outside this detector. Missing/different/invalid entries are never called Connected.
2. Select **读取** explicitly for production targets. Generated profiles include a read scope even when empty; zero selected means zero content reads. Old unscoped profiles retain test-only reads and never gain production access just because a new target is connected. **写入** is a separate opt-in. Writes also require read scope and the Workspace policy on Content; production policy changes require exact-ID Owner confirmation. Disabling Workspace writes works offline.
3. **生成配置**, then **预览合并** → **确认应用到…** to update the indicated user file (`~/.claude.json` or `~/.codex/config.toml`, honoring configured client-home overrides). Close the native client first and reload it afterwards. Only the LV999 entry changes; existing files receive byte-exact backups, and a changed file requires a fresh preview. Unsupported inline TOML needs a manual merge using **复制配置**. Do not put runtime-specific snippets or backups in this public repo.
4. **测试 MCP 通道** runs SDK initialize/tool discovery/a local read call. **测试本机客户端** runs the installed client against a temporary profile/working directory containing only LV999. Native Claude uses its MCP health check; native Codex uses App Server initialization/status discovery. Neither starts a model turn or alters an existing session. Isolated handshake success does not mean your saved user entry is installed/enabled in a live model session.

Native versions/capability limits are recorded in [the matrix](messenger-capabilities.md). For repeatable developer checks:

```powershell
npm run test:clients-native
```

## Developer fallback

The CLI/hidden local prompt from M0 remains available for recovery. It writes a credential before API verification and requires a known real test Workspace ID, so GUI enrollment above is the recommended path. Set `$testWorkspaceId` and `$testWorkspaceLabel` locally, never in repository fixtures, then run:

```powershell
./scripts/credential-vault.ps1 -Enroll -WorkspaceId $testWorkspaceId
npm run cli -- register --workspace-id $testWorkspaceId --label $testWorkspaceLabel --test
npm run cli -- verify --workspace-id $testWorkspaceId
```

The CLI's default state directory matches Tauri. `--data-dir` supports isolated temporary test state. `npm run mcp` starts stdio MCP. Generate installed client configurations from the desktop's AI Clients page: its stable managed launcher selects complete, hash-verified runtime bundles under the app's data directory. Existing MCP sessions retain their immutable executable/backend while new sessions use the current bundle. This avoids disposable CI paths and installer file locks. Configuration generation does not apply the entry or expose credential management as MCP tools.

## Startup and updates

In **Settings → Startup and updates** (设置 → 启动与更新), **Start with Windows** (开机自动启动) controls the current user's Windows sign-in entry. Enable it from the installed application. A portable or development build leaves the option disabled when there is no registration. At sign-in, DeskPet starts with the tray icon and companion. Launching it a second time opens the console. Closing the console leaves the pet running. Use the tray's Quit command to stop the application.

**Automatically check for updates** defaults on and persists locally. LV999 checks on launch and every six hours. A newer version produces a notice; only **Update to … & restart** starts installation. Pending, unknown or unverified content writes prevent installation. During installation a shared maintenance lease blocks new writes. The app verifies the package signature and its signed version before launching the installer; a download/verification failure keeps the current version. A working published release channel is required for an actual update.

## Release signing

`.github/workflows/release.yml` uses `tauri-action`, NSIS, the LV999-specific updater key, and this repository's `latest.json`. The public key is in `tauri.conf.json`. Local preview builds are unsigned; updater artifacts are created only with `tauri.release.conf.json` and a signing key.

A new LV999 key pair was generated locally in ignored `.tools/updater.key` and `.tools/updater.key.pub`. Do not regenerate it casually, commit it, copy Silverbench's key, or print it into a chat/log. Back up the private key securely before removing `.tools`. Before a release, configure Actions secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (this initial key has an empty password). No secrets were uploaded and no release was published during M0.

Tags must match the app version. The workflow creates a draft normal release for review. Drafts and prereleases do not establish a working `releases/latest` channel; publish an appropriate signed normal release only after its acceptance gate. Updater signatures are not Windows Authenticode signing and do not by themselves satisfy Smart App Control.

The Owner-approved v0.2.0 release is published, Actions signing is configured, and a real installed 0.1.9 → 0.2.0 update/restart passed. See [startup and update acceptance](qa/2026-11-21-updates-autostart.md) for retained settings, MCP continuity and remaining test boundaries.
