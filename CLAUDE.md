# Midnite Solar Dashboard — Project Knowledge

**App name**: Midnite Sentinel | **URL**: https://midnite-rose.vercel.app | **Repo**: https://github.com/szumlanski/Midnite
**Project path on Jason's Mac**: `~/Midnite/midnite/` (git root is `~/Midnite/`, Next.js project is `~/Midnite/midnite/`)

---

## Architecture

- `pages/index.jsx` — React frontend dashboard (screens and feature components inline)
- `components/ui/` — shared UI kit: `tokens.js`, `Icon.jsx`, `Logo.jsx`, `Button.jsx` (Button, IconButton, MoreMenu, Segmented, Switch), `Sheet.jsx`, `Alert.jsx` (confirmAlert, toast, AlertHost), `motion.jsx` (GSAP hooks); see Frontend Design System
- `styles/globals.css` — tokens as CSS variables, type scale, 44px phone targets, focus rings, Reduce Motion, `ui-*` classes
- `pages/api/midnite.js` — Next.js serverless proxy (handles auth + API signing)
- `public/favicon.svg` — Bold amber sun + sentinel eye icon
- `public/logo.svg` — Same design as favicon
- No `vercel.json`. No `output: standalone`. Standard Next.js build. Framework preset = Next.js.
- Deployment protection is OFF in Vercel settings.

**Environment variables in Vercel**:
- `MIDNITE_USERNAME` / `MIDNITE_PASSWORD` — legacy fallback only (not used in the SaaS flow).
- `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` — Supabase (client auth).
- `SUPABASE_SERVICE_ROLE_KEY` — server-only (proxy reads/decrypts linked accounts).
- `CREDS_ENC_KEY` — 32-byte secret for AES-256-GCM encryption of Midnite passwords. **Never change once accounts are linked.**

---

## Authentication (SaaS)  — see `SETUP_AUTH.md`
The app uses **Supabase Auth** (Google OAuth + email/password, email confirmation OFF). Flow:
1. **App login** (Supabase) → if no Midnite account linked, the **Link your Midnite account** screen.
2. The Midnite password is **encrypted AES-256-GCM** (`CREDS_ENC_KEY`, server-side) and stored in
   `midnite_accounts.enc_password` — plaintext never touches the browser or the DB.
3. `api()` sends the Supabase JWT (`Authorization: Bearer`) + the active `accountId`. The proxy verifies the
   JWT (`getSaasUser`), loads the user's linked account (`getLinkedAccount`, service role), `decryptCred`s it,
   and calls Midnite via `login()`.
- **Role** = `profiles.role` (`'user'` | `'admin'`). `isAdmin` (Admin tab + multi-account) is driven by this,
  NOT by the Midnite username anymore. Make an admin: `update profiles set role='admin' where email=…`.
- **Users**: exactly one linked Midnite account (relink via **Settings**). **Admins**: multiple, with a header
  account switcher (`activeAccountId` in `localStorage.midnite_account_id`). A Midnite account links to one app
  login only (global unique index on `midnite_username_lc`).
- DB schema + RLS in `supabase/schema.sql`. New proxy actions: `accounts` (returns role+email+linked accounts
  +profile+sitePhotos), `linkaccount` (validate→encrypt→insert, enforces one-per-user for role `user`),
  `unlinkaccount`, `updateprofile` (display_name/avatar_url), `setsitephoto` ({site,url}). The old `login`
  action is gone (Supabase handles auth).
- **Settings page** (`AccountSettings` modal, sub-tabs): **Midnite** (link/unlink/switch), **Profile**
  (display name + avatar), **Security** (change email/password via `supabase.auth.updateUser`), **Site Photos**
  (per Midnite-site image). Avatars + site photos upload to **Supabase Storage** public buckets `avatars`/`sites`
  (path `<uid>/…`, write-RLS to own folder); the public URL is saved to `profiles.avatar_url` / `site_photos`
  via the proxy (service role) so clients can't touch `role`. Re-run `schema.sql` after pulling — it adds the
  profile columns, `site_photos` table, buckets, and storage policies (idempotent).

## Midnite accounts (data sources behind the link)
- **End-user (Wise Naples)**: Senergytec API, sees its own site. **Installer (FLOSOL2)**: Eagle API, sees all
  managed sites via `terminaluserinfo`. These are what users/admins *link*; app admin is now a separate role flag.

## Site Data

- **Wise Naples** (reference "good" site): Group ID `47031`; 4 inverters `2426-90190114PH`, `2426-90190151PH`,
  `2426-90190186PH`, `2426-90190187PH`. Feed-in/export metering works correctly.
- **FLOSOL2 manages a fleet** (~8 sites): Wise Naples, Daggett Cayo Costa, Bochan, Mark Gorovoy, Jaime Theobald,
  OffTheHook, GaleanaFrank, **Dotsikas, Konstantinos** (the one with the export-metering quirk — see Known Issues).
- Inverter model in play: `MN 15-12KW-AIO` (AIO = all-in-one; serves house load through a smart/EPS port, so the
  AC `load` register reads 0 — hence `balanceLoad`).

## Current state / handoff (2026-06)
Stable and deployed to `master` (auto-deploys to Vercel). **This session** added the **SaaS auth layer**
(Supabase Google+email login, encrypted linked Midnite accounts, role-based limits, Settings page) on top of
the prior monitoring features. Full feature set now: month/year production reconstruction; Day == Month
consistency; Day ComposedChart (per-inverter/per-MPPT areas+lines+zoom); multi-toggle inverter selector;
balance-derived load; session caching; battery card; redesigned Live flow diagram; **month/year bar alignment
fix** (single `stackId` + `stackOffset="sign"`); Admin page (KV access log, energy-register read-out + fleet
scan, API debug runner, device-shadow probes); **Explorer tab** (chart any raw inverter parameter over ≤7 days
at 5-min res); **real-time Live overlay** (`flowrt`/getHybridFlowgraphRealTimeData, 5s poll, EPS-aware Home,
balance-derived battery); **per-inverter Settings ›** + fleet **Compare** (CSV export) from device-shadow
registers (`SETTINGS_MAP`, certain mappings only); **SaaS auth** (see Authentication section + `SETUP_AUTH.md`).
- **Ops note (this session):** a `/api/midnite` 500 spike came from per-request Midnite logins under 5s/1s
  polling → fixed with `loginCached` (4-min token cache) + graceful 409 on decrypt failure. Build marker
  (commit+time) shows at the top of the Admin panel to tell deploy-vs-cache.
- **Google login** is gated behind `NEXT_PUBLIC_GOOGLE_AUTH=1` (email-only until set).

### OPEN / PENDING
- **Notifications & alerts system** — ✅ **BUILT** (see the **Notifications / Alerts** section below). Per-device
  email threshold alerts + a 15-min heartbeat cron, portable `DeviceSnapshot` + pure engine, RLS tables, daily
  cap, Settings → Notifications UI with CRUD + test-send. Delivery via **Resend** (`RESEND_API_KEY`); cron secured
  by `CRON_SECRET`.
- **Daily digest email** — ✅ **BUILT** (see the **Daily Digest** section below). A morning recap of yesterday's
  performance (KPIs + hourly production/consumption chart + 7-day comparative trend + battery/self-sufficiency),
  rendered as **email-safe HTML** (no SVG — Gmail strips it). Per-user configurable send time + timezone; hourly
  cron (`/api/notifications/digest`). Settings → Notifications has the toggle + Send-test.
- **Recommended before paying customers:** security pass on the auth + `CREDS_ENC_KEY` encryption + RLS path.
- **Nice-to-have:** surface site photos beyond Settings (site header / Sites picker).

---

## API

**Base URL**: `https://service.midnitepower.com/API/CodeIgniter/index.php`

This is the ONLY working API. The newer `appsrv.midniteelectric.com` is NOT accessible from Vercel servers. Do not switch to it.

### Signing Algorithm

```js
// Sort params (excluding null, "", boolean), join as key=value&key=value&SALT
// AES-256-CBC encrypt with PKCS7 padding
const AES_KEY = "05469137076236813460585715952089";
const AES_IV  = "5161557162012237";
const SALT    = "05469137076236813460585715952089";
```

### Login (dual path)

The proxy tries **installer login first**, then falls back to **end-user login**.

**Installer (Eagle)**:
```
POST /Eagle/v1/Operation/login
Body: { MemberID, PassWord (capital W), sign }
Returns: { token } (MemberAutoID is null for installers)
```

**End-user (Senergytec)**:
```
POST /Senergytec/web/v2/Inverterapi/UserLogin
Body: { MemberID, Password (lowercase w), type: "1", remember: false, sign }
Returns: { token, MemberAutoID }
```

Note: field is `MemberID` not `memberID` or `Account`.

### Sites (installer only)

```
POST /Eagle/v1/Operation/terminaluserinfo
Body: { MemberID, Page: 1, EndUserName: "", OperationName: "", GoodsID: "", inDate, inTime, status: 0, sign }
Returns: [{ MemberID, GoodsID: [{GoodsID: "serial"}], MemberStateCount: [online,alarm,offline,disc], op_member }]
```

The Eagle token works with both Eagle and Senergytec data endpoints.

### Proxy Actions (`/api/midnite?action=X`)

All actions accept optional `username` and `password` in the request body. Falls back to env vars.

| Action | Endpoint | Required body fields |
|--------|----------|----------------------|
| `login` | (dual path above) | `username`, `password` |
| `sites` | `terminaluserinfo` (installer) | `username`, `password` |
| `status` | `InverterDetailInfoNewone` | `serials: string[]` |
| `day` | `dayProductionAndConsumptionAreaTime` | `sn`, `date` (YYYY-MM-DD) |
| `dayexcel` | `Eagle/v1//Excel/hybridStatusExcelMidNite` (GET, CSV) | `sn`, `date` (YYYY-MM-DD), `memberId` |
| `month` | `monthProductionAndConsumptionArea` | `sn`, `date` (YYYY-MM) |
| `year` | `yearProductionAndConsumptionArea` | `sn`, `date` (YYYY) |
| `logview` | (none — writes access log) | `site` |
| `adminlog` | (none — reads access log) | — (gated to `FLOSOL2`) |

**Critical**: All actions must exist in the proxy switch statement. If `status` is missing, the live tab crashes with a 400 error.

**Critical**: The `year` action must pass `date` to the API. Without it the API returns `{"status":false,"message":"no params"}`.

**`diagnostics` action** (admin-only, read-only, allowed on SHARED sites): the header "…" menu item **Download
diagnostics** sends `{siteName, memberId, memberAutoId, serials, autoIds, appView}`; the proxy captures, per inverter,
the raw `getInverterStatus`, `InverterDetailInfoNewone`, `getHybridFlowgraphRealTimeData`, day + CSV export for
today and yesterday, month and year, plus `normalized` (what `normalizeRich`/`normalizeDetail`/flow parsing make
of them). Secrets are redacted (`DIAG_REDACT`). Saved to `public.diagnostics` (RLS on, no policies = service role
only) and returned for a JSON download. Read captures with SQL:
`select id, site_name, created_at from diagnostics order by created_at desc;` then `payload->'inverters'`.
Built to diagnose Zeke Yewdall's shared 3-phase / AC-coupled sites (GC_EMS, 194WPC, GenevasWay, Peyton).

**Debug actions** (Admin page only; safe to keep): `probemonth`, `probemppt`, `vendorsrc`, `viewtest`,
`installertest`, `flow`, `rawstatus`, `debug`, `shadow`, `readsettings`, `shadowsweep`, `iotshadow`, `codelookup`,
`rtsweep`.

**Real-time data exploration** (read-only): the live power-flow path is already `flowrt`
(`getHybridFlowgraphRealTimeData`) — a synchronous query down the dongle's persistent Aliyun-IoT link, ~5s
refresh (the device's own sampling ceiling; 1s polling returns duplicates). To hunt for anything faster:
`vendorsrc` (crawls the vendor site's **public** JS bundles — no login needed — now also reports `streaming`
= any WebSocket/SSE/socket.io/signalr/mqtt transport + `realtimeContext` = how the flow graphic is fed/polled)
and **`rtsweep`** (`{serial}`, uses the installer token: probes ~22 candidate real-time endpoint names × Eagle/
Senergytec, flags any returning power-ish data, "interesting" hits first). Device-shadow is NOT a faster path
(only a partial 0x3000 power block, no live SOC/grid-V).

**`iotshadow`** (salvaged from a parallel session) is a *different* shadow path: the **Aliyun IoT** command
channel — `POST /Aliyuniotapi/iot/setShadowCommand` `{GoodsID, Command, sign}` writes a command into the unit's
Aliyun IoT shadow, then `receiveShadowCommand` `{GoodsID, sign}` reads the device reply. Hypothesis: poking the
shadow forces a fresh telemetry sample (an alternate real-time path to the Eagle `readDeviceShadow` sweep).
**`poke:true` is a WRITE** (default `command:"0"`, effect unverified) — use cautiously.

### Reading inverter settings (device shadow / Modbus registers)
The installer app's Remote-Setting dialog reads/writes inverter parameters via **device-shadow** endpoints.
- **Read all settings** (`readsettings` action): `POST /Eagle/v1/Inverterapi/readDeviceShadow_RA_New_AutoID`
  with `{ AutoId, ModbusArr: "[\"30B0\",\"2122\",…]" (JSON string of hex register codes), Force: 1, sign }`.
  With `Force:1` it returns the values **synchronously** in `r.data.data` (`{code: value}`) plus reachability
  flags in `r.data.status`. `readsettings` ships a default ~164-register set (Power-Control + Grid tabs).
- `getDeviceShadowStatus_RA` returns only ~5 cached status flags (`1A18/1A44/1A45/1A46/1A4E`) — NOT the full set.
- `shadow` action = the quick 5-flag read; `codelookup` searches the installer JS bundle for a code's label
  (note: register labels are NOT in the bundle, so this returns nothing useful — map codes via the UI instead).
- AutoIds seen: Wise INV-1 `65856`, Dotsikas INV-1 `56076`, OffTheHook INV-1 `51398`, OffTheHook master `2452-40920023PH` `51400`. **Writes: generator registers only, through the admin `genwrite` action** (see Generator control below). Never write any other register.
- **Inverter Settings detail** (`SettingsModal`, opened by a **Settings ›** link on each inverter card / detail panel):
  requests the `SETTINGS_MAP` register codes via `readsettings` and renders a plain-English, grouped list. The
  labels were captured **directly from the Remote-Setting form** (each `<input>` id embeds its register code, e.g.
  `hybridForm_2114` → "Floating Charge Voltage"), so they're certain — not value-guessed. `SETTINGS_MAP` =
  `[{code,label,group,unit?,scale?,enum?,bool?}]`, ~50 numeric settings across Power Control / Generator / Battery /
  General / Grid. **Raw-register scaling**: voltages ×10 (`scale:0.1`), frequencies ×100 (`scale:0.01`),
  power/percent/time ×1. **Omitted** (not certain): enum/dropdown fields (no value→label map) and the 32-bit
  protection-time fields (`5007(5020)` etc., split across two registers). NB: the form labels disproved earlier
  value-guesses — `2183` = "Max Time To Attempt Equalize" (not grid V), `212F` = "Stop Discharge Reconnect Voltage"
  (not battery V) — vindicating the certain-only rule. Dropdown/toggle enums hold **sparse value codes, NOT option
  positions** (Work Mode 0=Self-Consumption/3=Off-Grid; Power Control 0=Disable/3=Smart Meter; Battery Brand
  17=MidNite/33=Lithium-No-BMS; Meter Type 2=DTSU666) — each mapped only from a value confirmed on a real inverter;
  unknown values render `(raw)`. Toggles (`bool:true`) → On/Off.
- **`SettingsCompareModal`** (the **Compare settings** button beside the Live tab's "Inverters" heading):
  reads `SETTINGS_MAP` for **every** inverter at the site and renders a table (settings = rows grouped by section,
  inverters = columns). Rows whose formatted values differ across inverters are **highlighted amber with a ⚠**;
  a "Differences only" filter collapses to just those. The per-card **Settings ›** modal stays for single-inverter view.
- **Capacity Mode (SOC vs Voltage) — conditional battery setpoints:** the battery charge/discharge setpoints exist
  as BOTH an SOC-% set and a Voltage set; register **`2124` "Capacity Mode"** (`0`=SOC %, `1`=Voltage) selects which
  is active. `SETTINGS_MAP` tags each setpoint `mode:"soc"` or `mode:"voltage"` and the Settings modal +
  Compare table show only the set matching that inverter's `2124` (mode-independent rows — power limits, equalize,
  protection — always show). SOC codes: `211B` Discharge To, `2119` Charge To, `2144`/`2145` Start/Stop Recovery,
  `214A` Discharge End SOC. Voltage twins: `2113`/`2114`/`2180`/`2146`/`2147`/`214B`. Codes captured from the
  Remote-Setting form input ids (`hybridForm_211B` etc.) — certain, not guessed. (Battery **Capacity** `2112` was
  dropped: not a reliable register, and capacity is a live BMS value shown on the Battery card, not a config.)
- **`shadowsweep` action** (read-only discovery probe): sweeps a hex code range (`{autoId, from, to, chunk}`,
  ≤2048 codes/call) through the same `readDeviceShadow_RA_New_AutoID` `Force:1` live read and returns every
  code that resolved to a value. Surfaced in **Admin → Live Register Probe** — one **Read all** button sweeps the
  attribute space client-side in 2048-code windows (0x0000–0x6FFF), merges, shows only non-zero registers, and on a
  second run highlights **Δ vs the previous full read** (with a "changed only" filter). A **Match to live status**
  table cross-references each live reading (PV/grid/load/battery power, SOC, SOH, grid+battery V, Hz, temp) against
  the swept registers at sane per-unit scales (config codes excluded) to auto-label candidates. A **Watch power
  block** button polls a focused set (0x3000–0x301F + Hz/temp/batV) every 10s via `readsettings` so register values
  can be read off next to a live power-flow screen (resolves snapshot-timing ambiguity; best done at a site with
  active PV/battery). **Findings so far:** the shadow only exposes a small live set — a power block at 0x3000–0x3003
  (0x3002/0x3003 change on demand), plus rough 0x2562 Hz / 0x2563 temp / 0x212F battery-V. SOC, grid voltage, and
  currents are **not** in the shadow (0x0000–0xFFFF fully swept); they only update on the 5-min cloud report.
  Purpose: find which attribute IDs carry **real-time measurements** (power /
  voltage / current / freq / SOC) so we can offer an on-demand live stream instead of the 5-min cloud cache.
  Note: device-shadow codes (e.g. `0x2100`) are the cloud's **attribute IDs**, NOT raw Modbus addresses; the
  known set is all config — measurement IDs must be discovered empirically (run the probe twice; changing values
  are live). `Force:1` is an on-demand poll through the WiFi dongle (request/response, ~1-3s latency, possible
  rate limits) — near-real-time, not a true push stream.

### `dayexcel` — per-MPPT intraday (the day-chart CSV export)
The day endpoint has **no per-MPPT** breakdown. The installer site's day-chart **Download** button hits a signed GET that returns a CSV with `MPPT1/2/3` (V/A/W), per-phase grid/load, battery, etc. at 5-min resolution. `dayexcel` calls it (sign over `{MemberID, inDate, GoodsID}`; **no token needed** — sign-authorized), parses the CSV, and returns `{ rows:[{time, mppt:[w1,w2,w3], gridV:[L1,L2], gridHz}], activeMppts, header }`. Used only when **one inverter** is selected on the Day tab → production splits into stacked MPPT bands. `memberId` = `site.name` (the end-user MemberID, e.g. `Dotsikas, Konstantinos`).

**Full CSV column layout** (confirmed from the header): `Time, MPPT1, MPPT2, MPPT3, PV, Temperature, E-Today, E-Total, H-Total, Grid1, Normal Load1, Gen Port1, AC OUT(100A)1, Smart LoadB(50A)1, Smart LoadC(30A)1, Grid2, Normal Load2, Gen Port2, AC OUT(100A)2, Smart LoadB(50A)2, Smart LoadC(30A)2, GridFac, LoadFac, GenFac, Feed-In Energy Today, Purchased Energy Today, Consumption Today, Total Feed-In Energy, Total Purchased Energy, Total Consumption, Capacity, BMS_Version, SOC, SOH, BatteryTemp, Battery Current, Battery Voltage, Battery Power, Daily charge energy, Daily discharge energy, Total charge energy, Total discharge energy, smartLoadDay, smartLoadTotal, Outputs Energy Today, Outputs Energy Total`. The real export has a 4-row preamble (`Account`/`Model`/`SN`/blank); the actual column header is **row 5** (`f[0]==="Time"`). Most cells are `"V/A/W"` (parse first field for volts, middle for amps, last for watts) — and the **watt field is signed** (Grid `-410W` = exporting). **Exception: the `PV` column is in kW** (e.g. `"8.31KW"`), so PV-power is taken from the per-MPPT watt sum, not that column. Other cells carry unit suffixes parsed away by `numOf` (`kWh`, `HZ`, `℃`, `%`, `Ah`, `Hrs`). `Grid1`/`Grid2` = the two grid legs' **line-to-neutral voltage** (split-phase 120/240 V → ~120 V each leg); `GridFac` = grid frequency. The proxy locates columns **by header name** (with positional fallbacks) via the `ix(name,fallback)` helper — never hard-code indices.

`dayexcel` returns, per 5-min row: the legacy `mppt[]`/`gridV[]`/`gridHz` (Day chart) **plus a flat metric map** and a **`metrics` catalog** (`[{key,label,unit,group}]`). Every AC port (`mppt1-3`, `gridL1/2`, `loadL1/2`, `acOut1/2`, `smartB1/2`, `smartC1/2`, `genL1/2`, `bat`) is a `"V/A/W"` cell broken out into `{key}V` / `{key}A` / `{key}W`; plus frequencies (`gridHz/loadHz/genHz`), `soc/soh/capacity`, `temp/batTemp`, and the **cumulative counters** both daily (`eToday`, `consumptionToday`, `feedInToday`, `purchasedToday`, `chargeToday`, `dischargeToday`, `outputToday`, `smartLoadToday`) and lifetime (`eTotal`, `totalConsumption`, `totalFeedIn`, `totalPurchased`, `totalCharge`, `totalDischarge`, `outputTotal`, `smartLoadTotal`, `hTotal`). Parse helpers: `vOf` (first `/` field = volts), `aOf` (middle = amps), `wOf` (last = watts), `numOf` (scalar columns). The **full catalog is returned regardless of zero values** (gen/smart-load/unused legs stay selectable) — only a column entirely absent from the CSV variant is dropped. This feeds the **Explorer** tab (below).

### Explorer tab — chart any parameter(s) over a date range (5-min resolution)
A dedicated **Explorer** tab (**after Year**) renders `ExplorerChart`: pick any raw inverter parameters from grouped chips (Power / Voltage / Current / Frequency / Battery / Temperature / Energy today / Energy lifetime; **Select all** + **Clear**) and plot them at 5-min resolution over a **date range up to 7 days** (From/To pickers + `‹ ›` paging, clamped to ≤7 days and not into the future; each day's rows tagged `_date`, concatenated, metric catalog unioned). **Single inverter** (the CSV is per-inverter): on this tab the inverter selector is **single-select** (`InverterSelector single` — no "All", picking one replaces the current), defaulting to the first inverter. Each chart holds **two distinct units** (left + right axis); selecting parameters in a 3rd/4th unit **spawns additional charts below** (units chunked in pairs, in selection order). Multi-day x-labels are `M/D HH:MM`. Colors from `EXPLORER_COLORS` (by catalog index). The `dayexcel` cache is shared with the Day tab's MPPT/grid-voltage consumers (legacy `mppt`/`gridV`/`gridHz` fields retained).

### Response field names

- Day: `r.inTime`, `r.Production`, `r.Consumption`, `r.powerFromGrid`, `r.powerToGrid`, `r.SOC`
- Month: `r.day`, `r.Production`, `r.Consumption`, `r.powerFromGrid`
- Year: `r.month` (integer 1-12), `r.Production`, `r.Consumption`
- All wrapped in `{ Data: [...] }`

### normalizeDetail()

The `status` action calls `normalizeDetail(raw, sn)` before returning. Key logic:

**EPS auto-detect**: Some inverters (AIO and others) serve load through EPS port, not AC load port. `loadCurrpac` = 0, `epsCurrpac` has actual load. Auto-detect: if `loadSum === 0 && epsSum > 0`, use `epsCurrpac`/`epsVac`/`epsIac`/`EPSDay`/`EPSTotal`.

**Battery fields**: All battery data is in `InverterDetailInfoNewone` — no separate endpoint needed.
- `brand` = BMS brand (empty string = open loop / no BMS comms, e.g. lead acid)
- `SOC`, `SOH`, `volt`, `cur`, `BMS_temp`, `capacity` (Ah), `toPbat` (charge W), `fromPbat` (discharge W)
- `Etotal_batChrg`, `Etotal_batDischrg` in kWh → multiply × 1000 for Wh

---

## Frontend Design System

**Theme**: Light warm residential (not dark/glassmorphism).

### HIG rollout (2026-10)
The app is being brought in line with Apple's Human Interface Guidelines, one version per phase. Rules that apply
to this app: `docs/hig/notes.md` (source pages in `docs/hig/apple/`). Measured gaps + phase checklist:
`docs/hig/audit.md` (all 9 phases shipped, v1.0.0, 2026-10-02). Version history: `CHANGELOG.md` (version shows in the
Admin build marker; bump it with each user-visible change). Screenshot harness: `scripts/ui-check/` (fake data, no
network). Dark mode is deliberately skipped.

### Design Tokens (`components/ui/tokens.js`, mirrored as CSS variables in `styles/globals.css`)
```js
BG "#F7F4EF"  CARD "#FFFFFF"  BORDER "#EAE4DC"  TEXT "#1C1917"
MUTED "#716A65"   // secondary text, 5.3:1 (was #78716C)
FAINT "#A8A29E"   // 2.5:1: borders/dividers/disabled only, NEVER text
SOLAR "#D97706"  BATTERY "#16A34A"  GRID_IN "#DC2626"  GRID_OUT "#059669"  LOAD_C "#2563EB"  // fills, icons, dots
SOLAR_TEXT "#B45309"  BATTERY_TEXT "#15803D"  GRID_OUT_TEXT "#047857"  GRID_IN_TEXT "#B91C1C"  // small text
textTone(color)   // maps a fill color to its text-safe twin
CHART_PROD "#3B82F6"  CHART_CONS "#F97316"  CHART_BAT "#22C55E"  CHART_GRID "#94A3B8"  // unchanged
FS.caption/footnote/subhead/body/callout/headline/title3/title2/title1/large  // CSS vars, larger on phones
```
- Phone rules live in `@media (max-width: 768px)`; `.hide-phone` / `.hide-desktop` helpers.
- Targets: `var(--tap)` = 28px desktop / 44px phone. Phone inputs are forced to 16px (no iOS zoom).
- Icons: `<Icon name="…"/>` from `components/ui/Icon.jsx` (one stroke set); inside SVG use `svgIcon(name,cx,cy)`.
  No emoji as icons in the UI (emails are the exception: Gmail strips SVG).
- Buttons: `Button` (primary/secondary/plain/destructive), `IconButton`, `MoreMenu` (the "…" menu, rendered in a
  portal; destructive items red, last, after a divider), `Segmented`, `Switch` (role="switch").
- Pop-ups: always `<Sheet title subtitle onClose footer toolbar flush>` (bottom sheet + drag-to-dismiss on phones,
  centered dialog on desktop, Escape, focus trap). Never hand-roll a `position:fixed` overlay.
- Confirmations: `if(!await confirmAlert("Delete this alert?", {message, action:"Delete", destructive:true})) return;`
  and `toast("Alert deleted")` for finished actions. Never use `window.confirm`/`alert`. `<AlertHost/>` lives in
  `pages/_app.js`.
- Lists: `.ui-group` + `.ui-row` (grouped inset rows), `.ui-section-label`; empty states via `EmptyState`;
  loading via `.ui-skel` skeletons, never bare "Loading…".
- Logo: `components/ui/Logo.jsx` is the only drawing (index, faq, terms import it).
- Codemods (acorn AST, re-runnable): `scripts/hig/codemod-foundation.mjs` (FAINT text → MUTED, fontSize → FS,
  drop uppercase) and `scripts/hig/codemod-icons.mjs` (emoji → `<Icon/>`). Harness: `bash scripts/ui-check/run.sh`
  (`--only`, `--reduced`, `--perf`); keep it at 0 console errors.
- Motion (GSAP 3.15 + @gsap/react): `CountUp` (numbers glide between readings, equal values never animate),
  `Meter` (bars), `useStaggerIn` (cards ease in on tab/site change only), `useSlidingIndicator` (tab pills).
  Everything is off under `prefers-reduced-motion`. Keep tweens under 0.5s, transform/opacity only, and never
  animate on a poll that returned the same value.

### Logo
Bold amber sun with sentinel eye. Inline React `Logo` component in `index.jsx`, also `public/favicon.svg` and `public/logo.svg`. All three must match.

Design: navy `#0D1F33` rounded-rect background → 8 amber `#F59E0B` pill rays rotated 0/45/90…315° → amber disc r=66 → navy ring r=44 → cyan `#00C8E8` iris r=28 → navy pupil r=12 → white core r=5. All on 256×256 viewBox centered at (128,128).

### Mobile / Layout
- `AppHeader`: desktop = "‹ Fleet" back, site name, `Segmented` section tabs, Share, Settings, "…" (accounts, Sign out).
  Phone = back (or logo), compact title that fades in after the large title scrolls away, Share, "…" (Settings,
  Admin, accounts, Sign out). The phone large title + subtitle sit at the top of `<main>`.
- `TabBar` (phone only, ≤768px): exactly 5 sections (Live / Day / Month / Year / Explorer); Admin lives in "…".
- Inverter selector: horizontal scroll, no-wrap, `.inv-scroll` class (hidden scrollbar CSS)
- Pills show `INV-N · power` with last-8-chars SN as monospace subtitle

### Battery Panel (BatteryPanel component)
- Sums `charge`, `discharge`, `current` across all inverters with `voltage > 0`
- Averages `soc`, `voltage`, `healthPercent`, `temperature` from those same inverters
- Open loop detection: `brand === ""` → hide SOH/temp, label SOC as "estimated"
- All 4 inverters report the same battery bank (master inverter replicates to all)
- `capacityAh` is the total bank capacity (e.g. 3140 Ah = 10 × 314 Ah batteries)

---

## Frontend Data Flow

```
aggregateDayData(all)   — per-inverter responses, keyed by r.inTime; keeps per-inverter series pv{i}/loadNeg{i}
aggregateDayMppt(...)   — single-inverter: merges dayexcel MPPT (pv0/pv1/pv2) with day load/grid/battery/soc
aggregateMonthData(all) — keyed by r.day
aggregateYearData(all)  — keyed by r.month (integer), mapped to Jan/Feb/etc
```

Day view data is in **watts**. Month and year data is in **kWh**.

### !! CRITICAL: month/year production is RECONSTRUCTED, do NOT use the `Production` field
The month/year endpoint's `Production` field is **unreliable** on some inverter firmwares (mode 795 / AIO):
it comes back far too low — even **less than `ConsumedDirectly`**, which is physically impossible. Host,
token, login, and `MemberAutoID` make **no** difference (the consumer `view.midnitepower.com` reads the same
broken field). PV production is physically `ConsumedDirectly + powerToBattery + powerToGrid` (where PV energy
goes), which holds on every inverter — so `rollupProduction(r)` reconstructs it. Battery charge/discharge come
straight from `powerToBattery`/`powerFromBattery` (not a net heuristic). **Never revert month/year production to
`r.Production`.**

### Impossible rollup values are left out (`lib/rollupGuard.js`)
The month/year rollups occasionally return a physically impossible value for one inverter and one period
(Mark Gorovoy, Jan 2026: `powerToBattery` ≈ 4,204,844 kWh, so Year showed 4,204,844 kWh of solar).
`sanitizeRollupRow(row, days)` zeroes any energy field above `MAX_KWH_PER_INVERTER_DAY` (600) × days and reports
it. `aggregateMonthData`/`aggregateYearData`/`aggregateRange` attach the list as `.issues` on the returned array
(`summary.issues` on Day) and `RollupIssues` shows an amber note naming each value left out. The digest's
`aggregateMonth` uses the same guard. Do not remove the guard or hide the note.

### Day summary totals come from the MONTH rollup (so Day == Month exactly)
The Day chart shows the intraday power *shape*, but the Day **summary tiles** (Produced/Consumed/etc.) are read
from `aggregateMonthData(...)`'s entry for that day (`daySummary`), not by integrating power. This guarantees the
Day tab matches the Month tab. Integration (`* 5/60`) is only a fallback when the month rollup is unavailable.

### Load is balance-derived everywhere (`balanceLoad`)
AIO inverters serve the house through a smart/EPS port, so the AC `load` register reads 0. `balanceLoad(d) =
PV + gridImport + batteryDischarge − charge − export` recovers the true house load on all inverter types. Used by
SiteHero, InverterCard, InverterDetailPanel, and the Live flow diagram's Home node.

### Caching
`api()` has a session cache (`_apiCache`) for **historical, immutable** data only (`day`/`dayexcel`/`month`/`year`
where the date is before today/this-month/this-year). Current periods are never cached; live `status` is never
cached. Cleared on logout.

---

## Charts

**Day** is a Recharts **`ComposedChart`** (NOT a bar chart anymore): per-inverter **stacked Areas** —
production above zero (`pv{i}`, blue shades `PROD_SHADES`), consumption below zero (`loadNeg{i}`, orange
`CONS_SHADES`) — plus Grid / Battery net **Lines** and an SOC **Line** on a right axis, a draggable `<Brush>`
for zoom, the custom `DayTooltip` (per-inverter + totals), and the multi-toggle series legend. When exactly one
inverter is selected it renders **stacked per-MPPT** production instead (`dayMode.type === "mppt"`); a note below
the chart prompts this on multi-inverter sites (suppressed on single-inverter sites). The chart takes generic
`prodSeries`/`consSeries` descriptors so the same component handles inverters or MPPTs.

**Month** and **Year** are still `BarChart` (mirrored pos/neg). The bar-prop rules below apply to **them only**.

### !! MONTH/YEAR BAR ALIGNMENT — THE PERMANENT FIX !!

Recurring regression: the up (production) and down (consumption) bars render **side-by-side** instead of
flush over the zero line. The bulletproof fix is already in place and must stay:

**Every `<Bar>` (positive AND negative) shares ONE `stackId="a"`, and the `<BarChart>` MUST set
`stackOffset="sign"`.** With `stackOffset="sign"` Recharts stacks positives upward from 0 and negatives
downward from 0 at the *same* x — aligned, and each series keeps its own colour. **Without `stackOffset="sign"`
the default cumulative stacking draws the negative (orange consumption) bar *over* the positive (blue
production) one — production disappears.** Both pieces are required together.

```js
const BAR_MONTH = { barCategoryGap: "20%", maxBarSize: 22 };
const BAR_YEAR  = { barCategoryGap: "20%", maxBarSize: 44 };
```

- **DO NOT** split positives and negatives into separate stackIds (`"pos"`/`"neg"`). Different stackIds become
  side-by-side groups → misalignment. This was the old bug; the `barGap = -barSize` hack that "fixed" it was
  fragile and broke whenever sizing changed. The single shared stackId needs no `barGap`/`barSize` tricks.
- Day is a `ComposedChart` (areas/lines), so this does not apply to it.

**Other invariants that must never change:**
- Each `<Bar>` must have `activeBar={false}` — prevents white hover box (Recharts 3.x bug)
- `<Tooltip>` must have `cursor={false}` — same reason
- Do NOT add `verticalPoints` to `<CartesianGrid>` — causes misalignment
- Month/year use `consumptionNeg: -(d.consumption||0)` etc. to render below zero — do NOT use ComposedChart

### !! CHART COLORS — DO NOT CHANGE WITHOUT AN EXPLICIT REQUEST !!
The palette is intentional and consistent across the app. **Never recolor a chart/series as a side effect of a
redesign.** (A Day-chart redesign once silently changed grid → teal and battery → amber; it had to be reverted.)
The canonical series colors:
- Production / Solar = **blue** `CHART_PROD #3B82F6` (Day shades lead with this in `PROD_SHADES`)
- Consumption / Load = **orange** `CHART_CONS #F97316` (`CONS_SHADES`)
- Battery = **green** `CHART_BAT #22C55E` / `BAT_LINE`
- Grid = **gray** `CHART_GRID #94A3B8` / `GRID_LINE`
- SOC = green `SOC_LINE #16A34A`

If a color genuinely needs changing, confirm with Jason first.

---

## "Last updated" freshness indicators (data delay, NOT fetch time)
Every Live-tab surface shows how stale its data actually is, from the inverter's REPORT time — never our fetch
time. Two chips: **`UpdatedChip`** (`ageMin(lastUpdateTime)` = the 5-min `DataTime`, "Updated Xm ago", amber
>10 min) on the 5-min surfaces (inverter cards, battery card, hero/flow when not live); **`LiveChip`** (seconds,
self-ticking each 1s, green ●) on the live `flowrt` surfaces (hero PV + flow when the LIVE overlay is active).
`liveUpdatedAt` is stamped only when a flowrt sample's `SystemTime` genuinely ADVANCES (a new report), not on
every poll — so duplicate polls let the "Xs ago" honestly grow and it's timezone-robust (browser clock, not the
inverter's unreliable clock). Age helpers (`ageMin`/`fmtAge`) compare ET wall-clock via `Date.UTC` so the tz cancels.

## Live — Power Flow Diagram
Animated SVG (`FlowDiagram`/`FlowNode`/`FlowEdge`/`InverterGraphic`). Solar (top-left), Grid (top-right),
Battery (bottom-left), Home (bottom-right) around a center **SVG inverter cabinet** (`InverterGraphic`, a drawn
white unit — NOT a photo; user explicitly chose the SVG). Connectors are **squared/orthogonal elbows** (not
diagonal). Moving dots (CSS `flowdash` keyframes, `.flow-anim`/`.flow-rev`); **dot speed ∝ watts**
(`animationDuration = clamp(4000/|W|, 0.3, 3)s` — 10kW flows 2× faster than 5kW).
- Built from the **same `status` detail data** as the cards (5-min) so every node matches: `grid.netW`
  (+import/−export), battery net (`charge−discharge`), Home = `balanceLoad`. Aggregates the **selected**
  inverters; `flow.count` drives a **×N badge** on the inverter.
- **Real-time overlay (`flowrt` / getHybridFlowgraphRealTimeData):** on the Live tab a 5s poll of `flowrt`
  per selected inverter overlays live power onto `flowAgg` and `SiteHero` (only when a reading exists for
  **every** selected inverter, else falls back to 5-min `status`). A **LIVE** pulse shows on the flow header +
  hero. This endpoint **is** genuinely live: `SystemTime` ticks per second, the values refresh ~every 5s
  (verified by 1s logging) — the first poll can return one stale (cached) sample, then it goes live.
  **AIO/EPS handling (critical):** on AIO units the house is served through the **EPS** port, so `loadCurrpac`
  reads **0** and the real house load is in **`epsCurrpac`** — Home = `load>0 ? load : eps`. Battery net is
  **balance-derived** (`pv + grid + gen − load`) because the live `Pbat` sign is unreliable; live `SOC` can come
  back `0`, so fall back to the 5-min status SOC when live SOC ≤ 0. Getting Home right (= eps) also makes the
  smart-load node auto-suppress, since the smart-port reading IS that EPS house load (don't show it twice).
  Note: `flowrt` `SystemTime` can be **12h off** (inverter clock) — cosmetic. (Device-shadow registers do NOT
  carry real-time telemetry — only this flow endpoint does.)
- Node text sits on the side **away** from the inverter (`place="above"` top nodes / `"below"` bottom) so
  connectors never cross labels.
- Grid icon = drawn **transmission pylon** (`gridPylon`, passed via `iconSvg`), not a bank emoji.
- **AC-coupled solar ALWAYS enters through a smart port configured as an "AC coupled input"** (Jason, 2026-10-06).
  So on AC-coupled sites the smart-port reading IS the AC solar, not a load. The day feed's `Production` and live
  `TotalDCpower` are DC-only, which is why GenevasWay (AC-coupled only) has correct kWh (month rollup) but no
  solar graph. Open: find which field says a port is configured as AC-coupled (raw `smartPortA/B/C` object or a
  settings register; capture with Download diagnostics), then count that port's power as solar and keep hiding
  ports that are not AC-coupled (the Wise phantom below).
- **Smart-port readings from the status call are NOT displayed anywhere** (inverter cards, single-inverter view,
  flow-diagram fallback). `getInverterStatus` `smartPortA/B/C` come back identical on every inverter (Wise:
  3.8 kW / 15.0 kWh today on all five) with no smart loads wired (Jason, 2026-10-05). The proxy still passes
  `smartPorts` through; the raw CSV smart-load columns stay selectable in Explorer.
- **Optional nodes** appear only when active (>20 W): **Generator** (top-center), **Smart Load** (bottom-center)
  and **AC Couple** (left). Smart Load is **suppressed when it ≈ Home** (`|smartLoad − load| < max(80, load*0.1)`)
  — on AIO units the house is served through a smart port, so the reading IS Home and must not be shown twice.
- **Live gen + smart-load source (important):** in the live overlay, **gen and smart-load come from the 5s
  `flowrt` feed, NOT the 5-min `status`** (the 5-min smart-port values were phantom — e.g. a 25.8 kW "GEN" on an
  idle generator, an 8 kW "SMART LOAD" that was really the EPS house load). Gen = `flowrt.genCurrpac`; smart-load
  shows only a **genuine separate** EPS/backup load (`load>0 AND eps>0`) — zero on AIO units where the EPS port
  IS the house (folded into Home). **Smart loads are not a live signal** (`flowrt` carries no smart-port
  breakdown); that detail stays in the 5-min cards/Day/Explorer. **Generator-on-a-smart-port assumption:** when a
  smart port is configured as "generator input", we assume the inverter reports its power in `flowrt.genCurrpac`
  (the vendor's real-time flow field), so a running gen shows live and reads 0 when off. (Unverified — no gen has
  run during testing. If a future `flowrt` sample shows `genCurrpac:0` while a smart-port gen is running, the
  fallback is to derive gen from the live balance `gen = home − pv − grid − battery_net`, using `Pbat` magnitude
  with the sign from the SOC trend.)
- **Last-complete-snapshot:** when a `flowrt` poll doesn't cover every selected inverter, the diagram reuses the
  last poll where **all** inverters reported (cached per selection) rather than dropping to partial sums or the
  5-min status — old-but-correct over new-but-invalid. Only the cold start (before any complete live snapshot)
  uses the 5-min status.

## Off-grid sites: "grid" = generator (1.2.22)
On an off-grid site the cloud reports generator power and energy in the GRID fields (day feed `powerFromGrid`,
status `grid.netW`, rollup `powerFromGrid`; seen at OffTheHook: 29 kWh "Imported", 0 exported). Proxy action
**`sitemode` {sn}** (read-only, allowed for shared viewers, AutoId resolved server-side) reads `2100`/`213F`/`2122`
and returns `{known, offGrid (2100==3), workMode, genOnGridTerminals, genPort}`. The Dashboard reads it once per site
(first inverter with an AutoId; cached in `sessionStorage.midnite_sitemode:<sn>`) and provides
`GridSrcContext` `{gen}`; components call `useGridSrc()` -> `{gen, name, imported, icon}`. Relabels only, no
recoloring: Day/Month/Year legend + Day tooltip + line name, SummaryStrip ("From generator", Exported/Net hidden when
off-grid with 0 export), SiteHero, InverterCard, InverterDetailPanel, LifetimePanel, FlowDiagram (grid corner =
Generator, `flow.gen` folded in, separate gen node hidden). Harness: `UI_OFFGRID=1 bash scripts/ui-check/run.sh`.
Day chart (1.2.23): the Generator series (`showGrid`) defaults ON when `gs.gen`. SOC is drawn from `socS`, a centered
7-sample (35 min) moving average; the tooltip shows the raw `soc`. **Full screen:** `ChartFullscreen` (index.jsx) is a
portal layer, the one allowed exception to "always Sheet" (a Sheet cannot rotate): tries `requestFullscreen` +
`screen.orientation.lock("landscape")`, and on a portrait phone (`h > w && w <= 768`) draws the frame rotated 90deg
(`translate(Wpx,0) rotate(90deg)`, origin top left). X / Escape / leaving browser full screen closes it. Keep `requestFullscreen` (1.2.25 dropped it to avoid Android's exit notice; Jason preferred real full screen, reverted in 1.2.26). DayChart builds
its chart through `renderChart(h)` so the card and full screen share it. Harness screen `day-full`. Note: with the CSS
rotation (iPhone, upright) Recharts touch coordinates are not rotated, so tooltips/brush can mis-track; turning the
phone sideways gives a real landscape viewport and no rotation.

## Inverter Selector — focus-then-subset
`selectedSns` (array), defaults to all. **Tap behavior** (`toggleInv`): when *all* are selected (the default
aggregate), the first tap **focuses** to just that inverter; once narrowed to a subset, taps add/remove to build
a custom set (can't remove the last). **All** reselects everything. Applies to Day/Month/Year/Live. `chartInverters`
= inverters whose sn ∈ `selectedSns`; `allSelected` gates the aggregate Live panels. Effects key on `snKey` (the
joined sns). (Explorer uses `InverterSelector single` → `onPick`, unaffected.)

## Fleet View (`FleetView`, multi-site accounts only)
A fleet-management page that **replaces the Sites picker** for multi-site accounts (`authState==="fleet"`; the
`"sites"` route also aliases to it; `SiteSelector` is retained but unused). Routing lands multi-site accounts here;
the header's **‹ Fleet** back link (and `openFleet()`) returns to it; Fleet's own back link ("‹ Site") shows only when a site is selected.
Per site it fetches **both** `status` (5-min: SOC, energy-today, freshness, online-detection) **and** `flow` (live
5s power — the only feed that captures EPS/generator pass-through load) in parallel; first-load skeletons only,
background refresh keeps data. **Online = the live `flow` per-inverter `online` flag** (the API returns stale cached
data for offline sites, so "returned data" wrongly showed offline sites online — Daggett); power is summed from
ONLINE flow readings (offline → blank); load is EPS-aware (`load>0?load:eps`). **Sortable table on all widths**
(horizontal scroll on mobile — the card layout was reverted by preference). Columns: Site, **Status**
(Offline/Partial/Online from the flow flag, ranked so problems sort first), PV Now, Load, Battery SOC (+arrow),
Grid, PV Today, Exported, **Updated**. KPI summary (Sites/Online/Need-Attention/Fleet-PV-Now/Today; first three are
clickable filters), search, All/Online/Issues, sticky totals footer, CSV export, ↻ refresh + 2-min auto-refresh,
click-through to a site.

## Site Sharing (per-site, view-only) — `site_shares`
An owner shares ONE of their sites with someone by email; **credentials never move** — the proxy fetches the shared
site using the OWNER's stored creds (service role), scoped to the shared site only. **Schema:** `site_shares`
(owner_user_id, owner_account_id, site_name, shared_with_email, shared_with_user_id (null until signup), status
pending|active|revoked) in `supabase/schema.sql` — RLS lets the owner + recipient read. **Proxy:** `resolveAccount()`
accepts an accountId that's the user's OWN account or one **shared to them** (returns `sharedSites`); `loadSites`
extracted + `loadSitesCached` (3-min) reused by the `sites` action and scoping; `SHARED_ALLOWED` gates which actions
a viewer may call and `assertSharedScope` rejects serials/sites outside the share; write/admin actions blocked.
Actions: **`share_create`** (looks up recipient by email → active share + `buildShareMessage` email, or pending
invite + `buildShareInviteMessage` via Resend), **`share_list`** (outgoing+incoming), **`share_revoke`**; the
`accounts` action **claims pending invites** for this email on load and returns `sharedAccounts`. **UI:** a per-site
**Share** header button (`ShareModal`, a Sheet) + a central **Settings → Sharing** tab (`SharingSettings`: share any site,
manage/revoke, see incoming). Shared accounts appear in the **account switcher** (shown when own+shared > 1);
selecting one loads its shared sites; a **SHARED · view-only** badge shows and the Admin tab + Share button hide.
`loadContext`/`reloadAccounts` consider shared accounts so a recipient with no linked account of their own lands on
their shared sites. Degrades gracefully (no shared accounts, "run schema.sql" hints) until the table exists.

## Battery Panel
- Capacity kWh uses **nominal 51.2 V** (`capacityAh * 51.2 / 1000`), not live voltage.
- Shows live **rate** (`±%/hr` of rated capacity) and **ETA** (`fmtHrs` → time to full / time remaining), or `Idle`.

## Admin Page (FLOSOL2 only)
- `AdminPanel` renders on the `admin` tab; tab only shown when `isAdmin` (username `FLOSOL2`). `adminlog` is also
  server-gated (`403` otherwise).
- **Access Log**: `logAccess()` records `{type:"login"|"view", user, site, ts}`. `login` action logs logins;
  `logview` action (called from a `useEffect` on `site`) logs site views. `adminlog` reads it back.
- **Persistence**: uses **Vercel KV / Upstash Redis** REST when `KV_REST_API_URL`+`KV_REST_API_TOKEN` (or the
  `UPSTASH_REDIS_REST_URL`+`UPSTASH_REDIS_REST_TOKEN`) env vars exist; otherwise an in-memory buffer that resets on
  cold start/redeploy. Add the store via Vercel **Storage → Marketplace → Upstash (Redis/KV)** → connect → redeploy.
- **Energy Registers read-out**: per-inverter table (Grid now, Export today/total, Import today, PV today/total)
  from the live `status` feed, with a ⚠ flag = **exporting now but Export-Today ≈ 0** (stuck feed-in counter).
- **Scan all sites**: sweeps every managed site's live status and flags ones exporting but logging ~0 feed-in.
  Only meaningful while a site is **actively exporting** (run midday ET); "idle ✓" just means "can't tell now".
- **API Debug runner**: generic `action` + JSON-body caller + preset buttons (incl. `Read settings`,
  `Device shadow`, `Lookup codes`) for the debug actions.

## Known Issues / History
- **Month/year "didn't match Day" saga**: root cause was the broken `Production` field (see CRITICAL note above),
  not units or auth. Fixed by `rollupProduction`. The vendor's own consumer site shows the same broken field.
- No per-MPPT **history** endpoint exists on the JSON API (18 names probed → all `405`); per-MPPT day data is only
  available via the **CSV export** (`dayexcel`). Live per-MPPT is in `getInverterStatus` (`photovoltaic.mppts`).
- **Dotsikas zero-export (RESOLVED — inverter-side, not the app)**: the Dotsikas site (Naples FL) shows **0
  grid export** in month/year (and the stuck ⚠ flag) even though it clearly exports (the day feed `powerToGrid`
  is correct). Cause: the inverter's **feed-in energy counter is frozen** (Total Feed-In stuck; the day CT reads
  export instantaneously but the energy register doesn't accumulate). The monthly/yearly API faithfully reports
  that 0 — verified by comparing the raw `monthProductionAndConsumptionArea` for Dotsikas (all `powerToGrid:0`)
  vs Wise (correct). A full **164-register settings diff** (Dotsikas `56076` vs Wise `65856`) showed the **only**
  differences are the **generator configuration** (`2122=1` vs 0, `2156=1` vs 0, plus gen power/SOC params
  `2125/2126/2129`); every grid/feed-in/meter register is identical. So a generator-config flag (likely
  "Generator on grid side") gates feed-in accounting. **Fix is on-site only** (changing gen settings needs the
  inverter in standby — not remote). **Decision: do nothing in the app** — Day/Month/Year all show the honest `0`
  from the rollup (consistent). When a tech fixes it on-site, re-run Admin → Scan all sites to confirm. The day
  feed has the real export if an integrated workaround is ever wanted (rejected for now — "not changing the whole
  app over one site").

---

## Generator control (in progress, plan: Phase 0)
Plan of record: `docs/generator-plan.md`. Pilot site **OffTheHook**, master inverter **`2452-40920023PH`**.
Generator writes go to the master inverter only.

**Write path** (from the installer portal's public bundle `service.midnitepower.com/umi.*.js`, module 26404,
and chunk `766.*.async.js`, the Remote-Setting form):
- `POST /Eagle/v1/Inverterapi/setDeviceShadow_WA_New_AutoID` `{AutoId, ModbusArr, sign}`. `ModbusArr` is a JSON
  string of `{code: rawValueString}` with **only the changed fields**. The reply carries `RequestId`.
- Confirm: poll `POST /Eagle/v1/Inverterapi/getDeviceShadowResult` `{RequestId: JSON.stringify([id]), sign}` every
  2 s until `data[id].status === true`. Then read back with `readDeviceShadow_RA_New_AutoID` `Force:1`.
- Raw encoding (portal function `Is`): voltages x10, times `HH*256+MM`, the rest as typed.

**Generator registers** (labels and option values are certain, from the form and its i18n strings):
| Code | Meaning | Values |
|---|---|---|
| `2122` | Gen Port | 0 Not Enabled, 1 Generator, 2 Smart Load, 3 AC Coupling. The generator block shows only when 1. |
| `2156` | AGS (Auto Generator Start) dry contact | 0 Auto, 1 On, 2 Off |
| `2129` / `212A` | Generator Start / Stop SOC (%) | shown when `2124`=0 (SOC mode) |
| `2134` / `2135` | Generator Start / End battery voltage | x10, shown when `2124`=1 (Voltage mode) |
| `2136` | Generator Max Run Time (min) | |
| `2137` | Generator Standby Time (min) | |
| `2126` / `2127` | Max gen charge power / max input power from gen (W) | |
| `2151` | Run cycle (exercise) | 0 Disable, 1 Weekly, 2 Monthly |
| `2152` | Run day | 1 Monday .. 7 Sunday |
| `2153` | Run date (monthly) | 1-31 |
| `2154` / `2155` | Cycle start / end time | `HH*256+MM` |
| `219B` | Generator Cold Start (portal label; bundle id says "DryContactWake-Up") | toggle, not writable |

**OffTheHook baseline** (portal Read, 2026-11-11, master `2452-40920023PH` = **AutoId `51400`**; INV-1 `51398` is
NOT the master): `2122`=1 Generator, `2124`=0 SOC mode, `2129`=15, `212A`=35, `2127`=32000, `2126`=26000,
`2136`=0, `2137`=0, `2156`=0 Auto, `2151`=0 Disable, `2152`=1, `2153`=1, `2154`=0, `2155`=0, `219B`=1.
So the site already auto-starts the gen at 15 % and stops at 35 %. `2136`=0 most likely means "no max run time"
(unverified). Writing `2136` as a Run-now cap also caps the native auto runs, so restore it after each forced run.
`2122` is "Smart Load 1 (GEN) Adjust In Standby Mode": it needs standby, so it is never written.
`genwrite` resolves the AutoId from the serial on the server and refuses a mismatch.
**Write path VERIFIED 2026-11-11** on OffTheHook master (`51400`): `2136` 0 -> 0 returned `{status:true, RequestId}`,
the first `getDeviceShadowResult` poll returned `data[id].status:false`, a later one returned `status:true` with
`data.result: {"2136":"0"}`, and the read-back matched (`verified:true`). Took about 4-20 s.
`2156` AGS 0 Auto -> 2 Off also verified the same day (read-back can come back as a string, `"2"`).
`2129`/`212A` 15/35 -> 16/36 in one write (two codes in one `ModbusArr`) also verified; Jason restored 15/35 in the
portal. So multi-register writes work, which the window rewrites need.

So **Run now = `2156`=1, Stop = `2156`=2, back to automatic = `2156`=0**, and the inverter has native SOC
auto-start (`2129`/`212A`) plus a native exercise cycle. Dotsikas reads `2156`=1 (AGS forced **On**).
`genwrite` (admin only): allow-list `GEN_WRITABLE` (now in `lib/generator/registers.js`, shared) with ranges, refuses a serial that
is not the named master, reads before, writes, polls the result, reads after, returns `verified`. `dry:true`
reads every generator register and writes nothing. Admin → API Debug → **Gen write (dry)** preset.

### Generator server (Phase 2, branch `gen-phase2-server`; gen_* tables applied via `supabase/generator.sql`)
- **`lib/generator/core.js`** (pure, client-safe): `evaluateGen` (force first, even with the master switch off:
  deadline / target %; then master off = `run:null`; no SOC = `comms_lost_action`; else hysteresis on the active
  setpoint + max run), `activeSetpoint` (lowest `priority` wins, ties = list order, else defaults),
  `windowCoversMinute` (start==end = all day; a wrap window's after-midnight part belongs to its start day),
  `overlappingPairs`, `validateWindow`, `siteKeyOf`, formatters, and `localParts`/`zonedTimeToUtc`/`computeNextRun`
  (weekly exercise, `days_mask` bit 0 = Sunday, `time_local` HH:MM in the site tz, DST-safe).
  `history.js` = `summarizeRuns` (totals/daily/monthly/runs, split at local midnight). `control.js` = `planControl`.
- **`lib/midniteServer.js`**: `readShadow(auth, autoId, codes)`, `writeShadow(auth, {autoId, writes})` (allow-list
  only, throws 400 otherwise; read, write, poll every 2 s x10, read back, `{verified, before, after}`), plus frozen
  copies `getSaasUser`, `loadSitesWithAutoIds(Cached)`, `fetchFlowRt`.
- **`pages/api/generator.js`** `POST ?action=X`, Supabase JWT, `body.site_key` = sorted serials joined with ",".
  Access = `canControlGen`: `gen_sites.enabled` AND (own linked account holds the site OR active `site_shares` row
  for `gen_sites.site_name`/`owner_account_id`, verified against the owner's site list). **Share recipients can
  control the generator** (their only write). Admins always. Writes go only to `gen_sites.master_sn`, AutoId
  resolved from the serial and checked against `master_auto_id`. Every write adds a `gen_events` row
  (actor id/email/name, role owner|shared|admin, before/after, success/error).
- Actions: `state`, `control {op:start|end|stop|auto, runMin, targetPct}` (`?dry=1` returns the planned writes),
  `saveConfig`, `setMaster {enabled}`, `setAlerts {email,push}`, `saveWindow`, `deleteWindow {id}`,
  `reorderWindows {ids}`, `saveSchedule` (oneoff `starts_at` / exercise `days_mask`+`time_local`), `deleteSchedule`,
  `history`, `events {limit, before}`, admin `siteToggle {site_key, site_name, enabled, master_sn, accountId}`.
- **start** = save the inverter's 2136 and 2156 into `gen_config.saved_max_run_min` / `saved_ags` (once per run),
  write 2136=runMin, then 2156=1, set `force_on`/`force_until`. **end** (the normal end of a Run now: time up, target
  reached, or the Stop button) = 2156 back to `saved_ags` (**the AGS setting before the run**, Jason 2026-11-12;
  Auto if none saved), then restore 2136. **stop** = 2156=2 (explicit Off) then restore 2136. **auto** = 2156=0
  then restore 2136.
  **Activity log = every state change, with who (Jason, 2026-11-12):** `gen_events` rows for every user action
  (actor id/email/name/role + `after.client` {ip, device}), every cron action (`SYSTEM_ACTOR` + `after.on_behalf_of`
  = the user whose Run now or schedule caused it), the generator seen starting/stopping (`generator_started`/
  `generator_stopped`), alerts sent (`alert_*_sent` with counts), settings copied from the inverter
  (`seed_from_inverter`), AGS changed outside the app (`external_ags_change`), and the admin `genwrite` tool
  (`admin_register_write`, in `pages/api/midnite.js`). New writes must add a `logEvent` call; no silent changes.
  **Automatic switch = AGS (Jason, 2026-11-12):** `setMaster {enabled}` writes `2156` (on = Auto 0, off = Off 2,
  verified) and only then flips `gen_config.enabled`; during a Run now it doesn't write, it sets `saved_ags` so the
  run's end applies the choice. `state` (live) syncs `enabled` to the real `2156` when no run is active (portal
  changes show up). `stop` turns the switch off, `auto` on, `end` follows the restored AGS (`automaticAfterOp`).
  Schedules run whether the switch is on or off (the run restores AGS when it ends). Helpers in `control.js`:
  `agsForAutomatic`, `automaticFromAgs`.
  **Seeding (Jason, 2026-11-12):** the first time the server reads a site's inverter (`siteToggle` or a live `state`),
  `seedFromInverter` copies its `2129`/`212A`/`2136` into `default_start_pct`/`default_stop_pct`/`default_max_run_min`
  AND `applied_start_pct`/`applied_stop_pct`, only while `applied_start_pct` is null. So switching Automatic on never
  overwrites the inverter's own values (OffTheHook 15/35) with the built-in 20/80.
  **Slow confirmations (1.2.5):** a write the cloud accepted (RequestId) but not confirmed in time is `pending`, not a
  failure: the op continues and the force state is saved, so a late landing is labeled Run now and ends on time. Only
  a refused write fails; a failed user `start` puts 2136/AGS back. writeShadow re-reads up to 3x (cron: 0).
  **All inverters (1.2.11, Jason):** every generator write (Run now/end/stop/auto steps, the Automatic switch, the
  cron's threshold writes) goes to EVERY inverter at the site in parallel (`siteAutoIds` master first + `writeAll`):
  on a parallel stack the settings must match or nothing happens. Reads still come from the master. If any
  inverter's AutoId is missing the write is refused. The admin `genwrite` tool stays master-only.
  **Resync (1.2.12, Jason):** writes don't always stick, so the tick cron (`resyncSite` in tick.js, pure
  `lib/generator/resync.js` `planResync`) reads `2156/2136/2129/212A` on EVERY inverter each minute and rewrites any that
  differ from `desiredSettings(cfg)` (Run now: 1 / force_max_run_min / 95 / 100; otherwise applied_ags /
  saved_max_run_min / applied_start/stop_pct), repeating each minute until all match (`resync_write` events). Outside a
  run, a master that differs with no app write in the last 5 min = changed outside the app: adopted into the config
  (`external_setting_change`) and copied to the others. `saved_max_run_min` is now kept after end/stop/auto and
  cleared only after THREE consecutive
  minute checks find every inverter right (`end_check_ok` 1-2, then `end_confirmed`; any resend restarts the count).
  While restoring, the master is never adopted (always enforced). The Control card shows a restoring note.
  **AGS On is never resting (1.2.15):** `restingAgs()` in control.js maps 1 -> 0 for the saved pre-run AGS, the end
  restore, the resync's desired 2156, and the UI "goes back to" text; resync never adopts a master reading 1 and the
  `state` sync ignores 1 outside a run. A leftover On had kept OffTheHook's generator running.
  **Watchdog (1.2.17, Jason):** pure `lib/generator/watchdog.js` `planWatchdog({cfg, reading:{w,v}, now, events})` runs in
  the tick before resync, from `runReading(live, wiring)`. CHARGING = W > 200, GENERATOR ON = V > 50 (gen keeps voltage
  through its cool-down). During a run: `start_confirmed` (V or W), `charge_confirmed` (W), alerts `start_not_confirmed`
  (nothing at 10 min) and `charge_not_confirmed` (V but no W at 15 min). After an end (end/stop/cron_force_end; not
  control_auto) for 60 min: `charge_stop_confirmed` when W gone; `stop_confirmed` when V and W gone (done). Still charging
  at 5 min, or voltage still at 15 min -> `watchdog_stop_sent` + alert (every 5 min) and resync `overrides` {2156: 2} on
  every inverter, held until `stop_confirmed`. Gen leg V comes from `fetchGenLegs` (live status). Alerts use
  `notifyGeneratorEvent(site,'warn',{title,text})`. One-off/exercise runs share the same path.
  **Propagation test (1.2.19):** admin `propTest {op:start|stop|status}` in generator.js + cron `pages/api/generator/proptest.js`
  (every minute) + pure `lib/generator/proptest.js` + `components/generator/PropTestCard.jsx` (under the Admin generator card).
  Writes only `2153` (inert while 2151=0) to one inverter at a time, ~2 min trials, reads all at ~10/30/45/75/110 s,
  rows `prop_run`/`prop_trial` in gen_events (op `export` + the card's **Download raw data** = every trial row + the other gen_events in the run window, as JSON) (hidden from Activity and from the watchdog/resync queries). Skips a minute
  with a real generator write; restores the original 2153 at the end. NB gen_events' time column is `ts` (not
  `created_at`; queries alias `created_at:ts`).
  **Run now SOC (1.2.9, Jason):** in SOC mode (2124=0) start also writes `212A`=100 THEN `2129`=95 (separate writes:
  a combined write left 95/35 on OffTheHook; restore lowers 2129 first, then 212A) because the inverter won't charge from the gen above its start/stop %; end/stop/auto put
  back `applied_start_pct`/`applied_stop_pct` (seeded from the inverter's 2129/212A on the first start if null).
  **Run now phases (1.2.6):** the user `start` writes with `{tries:2, rereads:0}` and returns fast; ControlView shows
  Start sent (force_on, AGS not 1) -> Starting (AGS 1) -> Running (power seen); GeneratorTab polls `state` every 5 s
  while force_on and not running, else 30 s. No re-send: it waits until running or `force_until` (cron ends it).
  Refuses to start if the current 2136 or 2156 can't be read. The register writes live in ONE place, `applyControl`
  in `lib/generator/server.js` (shared by the `control` action and the tick cron). Not yet: master re-detection.
- Live generator/grid power in `state` and the tick cron is the SUM over every inverter at the site
  (`fetchSiteFlowRt`); SOC/time/V/Hz come from the master.
- `state` (live) `live.genLegs` comes from `fetchSiteGenLegs` (1.2.21): `fetchGenLegs` on every inverter (`siteAutoIds`), `combineGenLegs` = V/Hz from the master, A/W summed, `count`. Originally: `live.genLegs` from `fetchGenLegs` (`getInverterStatus` `data.gen.lines` V/A/W + Hz, the
  MNP app's source) for the master; the 5-min CSV `live.legs` (`genLegsCached`) is only the fallback.
- `state` also reads `213F` (Generator input location) and `2100` (Work Mode) from the master and returns
  `genLocation: 'grid'|'gen_port'` and `offGrid` (null when unread). Both are read-only; never writable.
- Tests: `node --test` (files in `test/`, mocks only, no network or DB).

### Generator cron + alerts + push (Phase 2b, branch `gen-phase2b-cron`)
- **`pages/api/generator/tick.js`**: every minute (`vercel.json` `* * * * *`), `CRON_SECRET` like the heartbeat
  (Bearer, `x-cron-secret` or `?secret=`). `?dry=1` logs in and reads live data, returns each site's plan, and writes
  nothing (no inverter writes, no DB writes). Sites run in parallel, each in its own try/catch. Per site: in-memory
  guard + a column-free lease (`gen_config.updated_at` set ~58 s into the future with an atomic
  `update ... where updated_at <= now`; a future `updated_at` = another tick holds the site). Logs in with
  `gen_sites.owner_account_id`, resolves the master AutoId (`resolveMasterAutoId`), reads `213F`/`2100`/`2124`
  (cached 1 h per instance), `fetchFlowRt` for the master, and the 5-min status only when SOC is missing or a
  grid-side gen needs grid V. `fetchFlowRt` now also returns `gridV/gridHz/genV/genHz` (field names unverified, null
  when absent).
- **`lib/generator/tick.js` `planTick` (pure, tested)** decides; the route only carries the actions out:
  - Running: `213F`=1 (gen on grid terminals) AND Off-Grid -> grid V > 50 or |grid W| > 200; grid side on a
    grid-tied site = unknown. Else gen W > 200 or gen V > 50. No usable reading (flow failed or `online:false`) =
    unknown: runs and `observed_*` are left alone.
  - Runs: running + no open `gen_runs` row -> open (source `schedule` if a schedule fired in the last 10 min, else
    `force` if `force_on`, else `auto`; scheduled starts also set `force_on`, hence that order) + start alert.
    Close only on the 2nd not-running tick in a row, `ended_at` = the first not-running `observed_at` + stop alert.
    Peaks W/V/Hz kept while open.
  - Writes, max 2 `writeShadow` calls and one control op per site per tick: (1) forced run past `force_until` or
    at `force_target_pct` -> `applyControl` op `end` (AGS back to `saved_ags`, 2136 restored; event `cron_force_end`); (2) else the earliest due schedule
    -> op `start` with `duration_min`/`target_pct` (event `cron_schedule_start`), marked fired (one-off) or
    `next_run_at` advanced (exercise). A due schedule is skipped and marked (`cron_schedule_skipped`) when the master
    switch is off, a forced run is already on, or it is > 15 min late; it is deferred (not marked) when a forced
    run ends in the same tick. (3) else, master switch + `auto_enabled` + no forced run: if `activeSetpoint` for now
    (site tz) differs from `applied_start_pct/applied_stop_pct`, ONE write of `2129`+`212A` (event
    `cron_thresholds`), skipped in Voltage capacity mode (`2124`=1), 10-min backoff after a failed write. An accepted-but-unconfirmed write (RequestId) still sets `applied_*` (1.2.20), so the resync enforces the window values instead of writing the old ones back.
  - Time budget (maxDuration 60): no control op with < 40 s left, no threshold write with < 25 s left.
- **`lib/generator/alerts.js` `notifyGeneratorEvent(site, 'start'|'stop', {source, socPct, durationSec})`**: never
  throws; skipped when `gen_config.alerts_enabled` is false. Recipients (deduped): accounts verified to hold the site
  by logging in (candidates: the owner account, an end-user account whose login is the site name, accounts of users
  who saved `gen_alert_prefs` for the site), active `site_shares` recipients (verified like `canControlGen`), and
  all admins (Jason, 2026-11-12: everyone with access gets alerts; each turns theirs off in Alerts). Start alerts
  name who started a run (`info.initiator`: the Run now user `force_started_by`, or the schedule's `created_by`). Channels from `gen_alert_prefs` (email + push default on). Email
  via `send()` with the shared `shell()` (now exported from `deliver.js`, optional footer); no SVG.
- **`lib/push/server.js`**: `getVapidKeys` (env `VAPID_PUBLIC_KEY`+`VAPID_PRIVATE_KEY` [+`VAPID_SUBJECT`] win, else the
  `vapid_keys` row, generated once with a plain insert so a lost race re-reads the winner; never regenerated),
  `pushToUser(userId, {title, body, url, tag})` (404/410 deletes the row, other errors bump `failure_count`),
  `parseSubscription`. `web-push` is imported lazily.
- **Push actions in `/api/generator`** (any signed-in user, no `site_key`, not via `canControlGen`): `pushKey` ->
  `{publicKey}`, `pushSubscribe {subscription}` (PushSubscription JSON, upsert by endpoint for this user),
  `pushUnsubscribe {endpoint}`, `pushTest` (test push to the caller; 404 when they have no subscription).

### Generator UI (Phase 3, 1.1.7, `components/generator/`)
- **Tab**: `pages/index.jsx` calls `state {site_key, live:false}` on each site change (`gen` state); `site.enabled`
  shows `GEN_TAB`. 403/404/any error hides it. Desktop: Segmented gets Generator before Admin. Phone: TabBar stays
  5 items, Generator replaces Explorer and Explorer moves to the "..." menu (`AppHeader menuTabs`). Deep link
  `tab=generator` falls back to Live when the site is not enabled. The SHARED badge reads "Shared · view only,
  generator control allowed" on enabled sites.
- `GeneratorTab.jsx`: Segmented Control / Automatic / Schedules / History / Activity / Alerts (last view in
  `localStorage.midnite_gen_view`). Control polls `state` with live reads every 30 s via `usePolling` (hidden tab =
  no calls); other views reload with `live:false`. `shared.jsx` = `genApi` (JWT + accountId, throws the server's
  error text with `e.status`), form bits, `FreshChip` (stamps only when `live.flow.time` advances).
- `ControlView.jsx`: running = observed gen W > 20 (grid W when `genLocation==='grid'`), label "Generator (grid
  terminals)". Run now = disclaimer Sheet once per user (`localStorage midnite_gen_disclaimer_v1:<email>`), then
  `confirmAlert`, then `control start`. During a run the big **Stop generator** = `control end` (ends the run, AGS back
  to its pre-run value, `saved_ags`); secondary **Return to automatic** = `auto`, **Turn generator off** = `stop` (AGS
  Off, no automatic starts; behind a destructive confirm). Inverter mode (AGS 2156) shows in the status card. A ref blocks double taps; "Sending to the inverter..." shows during the
  ~25 s write; server errors are shown verbatim.
- `AlertsView.jsx`: push via `lib/push/client.js` + `pushKey`/`pushSubscribe`/`pushUnsubscribe`/`pushTest`
  (404/400 = "not switched on yet"). iPhone outside the installed app is told to Add to Home Screen.
- `GeneratorAdminCard.jsx` (top of AdminPanel): enable Switch + master pills (preselects `2452-40920023PH`),
  `siteToggle`; shows stored master and who last enabled/disabled it (from `events`).
- History chart follows the bar rules; colors `GEN_AUTO/GEN_FORCE/GEN_SCHEDULE/GEN_MANUAL` in tokens.js.
- Harness: `scripts/ui-check/fixtures-gen.mjs` answers `/api/generator` (OffTheHook enabled mid-run, others 404);
  screens `gen-control`, `gen-automatic`, `gen-window`, `gen-schedules`, `gen-history`, `gen-activity`, `gen-alerts`.

## Strings (per-MPPT names + daily energy), 1.2.0
Schema: `supabase/strings.sql` (`site_mppt_labels`, `mppt_daily`; RLS on, no policies = service role only).
- **Labels are per inverter SERIAL + MPPT number (1-3)**, never INV-N. Optional `kw_dc` (0 < x <= 100). Anyone
  with access to the site can edit: owner account holds it, an active `site_shares` row, or admin (Jason's decision;
  same rules as `canControlGen` minus `gen_sites.enabled`, in `lib/strings/server.js` `canAccessSite`).
- **`pages/api/strings.js`** `POST ?action=X`, Supabase JWT, `body.site_key` = `siteKeyOf(serials)`:
  `get` (labels + inverters in INV order + MPPTs active in the last 14 days of `mppt_daily`), `save {sn, mppt, label,
  kw_dc}` (label trimmed, max 40, empty label + no size = row deleted; logs a `gen_events` row `string_label_change`
  with before/after + actor/client like generator.js), `energy {from, to}` (<= 366 days; rows + `summarizeEnergy`;
  flags always over the 7 days ending at `to`), `backfill {days}` (admin only, <= 60 days, skips stored inverter-days,
  4 parallel CSV fetches, stops at 45 s and returns `remaining`; the UI loops until 0).
- **`lib/strings/energy.js`** (pure, tested): `computeMpptDay` (trapezoid over real sample times, gaps > 15 min not
  bridged, negatives clamp to 0; `samples` = readings > 1 W), `etodayFromRows` (max E-Today), `rowsToStore` (store
  MPPTs active that day, plus ones active in the last 120 days so a dead string shows 0 kWh), `flagUnderperformers`
  (median of the site's strings; basis kWh/kW only when EVERY string has a size, else raw kWh; flag > 15% below),
  `summarizeEnergy` (per string, per day/month, E-Today counted once per inverter-day, cross-check > 10% =
  mismatch), `nightlyDue`.
- **`lib/midniteServer.js` `fetchDayExcel` / `parseDayExcelCsv`**: frozen copy of the `dayexcel` CSV fetch + parse
  (MPPT V/A/W + E-Today only). `pages/api/midnite.js` is unchanged.
- **Cron `pages/api/strings/daily.js`** (`vercel.json` `15 * * * *`, `CRON_SECRET`, `?dry=1`, `?site_key=` forces one
  site): sites due when their local hour (gen_sites.timezone, else America/New_York) is 1-5 AM; collects YESTERDAY for
  inverters with no row yet (so 1 AM does the work, 2-5 AM retry). All linked accounts, deduped by site_key, first
  account wins; site name = CSV `MemberID`. Skips all Midnite logins when no tz is in its window. Budget 45 s.
- **UI**: names via context (`components/strings/labels.jsx`: `useStringLabelsState(siteKey)` in the Dashboard,
  `StringLabelsContext.Provider`, `useStringLabels().nameOf(sn, n)`, fallback "MPPT n"). Used by InverterCard,
  InverterDetailPanel, the Day chart MPPT bands, Explorer `mppt{n}W/V/A` chip labels. **Settings → Strings**
  (`StringsSettings.jsx`, only with a site open; Save shows once a row is edited). **Strings view on the Month and Year tabs**
  (Jason, 2026-11-12; moved off the Day tab): a **Site | Strings** `Segmented` above the chart (`periodView`, remembered in
  `localStorage.midnite_period_view`); Strings renders `StringsSection` with `period={kind:'month'|'year', value}` +
  `onPeriodChange` so its ‹ › pager and the tab's month/year stay in step (Month = daily bars, Year = monthly bars).
  Without `period` it falls back to the old range picker: 7 days / 30 days / This month / This year (by month),
  stacked bars by string (Month/Year bar rules: one `stackId`, `stackOffset="sign"`, `activeBar={false}`,
  `cursor={false}`), table (kWh, kWh/kW, share of inverter), cross-check note, admin
  **Backfill 30 days**. **No underperformer warnings in the UI** (Jason, 2026-11-12: strings differ in rating and one
  is paralleled, so the site-median comparison is useless; the server still returns `flags`, unused). **Toggles:** inverter
  pills hide/show all of an inverter's strings, string chips hide/show one; chart only, remembered per site in
  `localStorage.midnite_strings_hidden:<site_key>`; hidden rows dim in the table. Backfill VERIFIED 2026-11-12 on
  OffTheHook: 30 days came back (CSV works beyond 7 days); strings summed within 2% of E-Today. Colors `STRING_COLORS`/`stringColor(mppt, invIndex)` in tokens.js: teal = MPPT 1, mustard =
  MPPT 2, indigo = MPPT 3, a shade per inverter (clear of every existing series color).
- Harness: `scripts/ui-check/fixtures-strings.mjs` (Wise Naples, INV-3 MPPT 2 shaded ~26% low); screens `strings`,
  `settings-strings`.
- **Unverified:** whether the CSV export returns data for dates more than 7 days back (backfill depends on it; the
  Explorer only ever asks for <= 7 days). Run Backfill once and check `stored` vs `empty`.

## PWA (install + push), generator plan phase 4
- `public/manifest.webmanifest` (name "Midnite Sentinel", short_name "Sentinel", standalone, background `#F7F4EF`,
  theme `#0D1F33`). Icons `public/icon-192.png`, `icon-512.png`, `icon-512-maskable.png`, `apple-touch-icon.png`
  are rendered from `public/logo.svg` by `node scripts/pwa/render-icons.mjs` (re-run if the logo changes). Linked in
  `pages/_document.js` with the apple-mobile-web-app metas.
- `public/sw.js`: skipWaiting/clients.claim, `push` (JSON `{title, body, url, tag}`), `notificationclick` (focus or
  open `url`). **No caching of app or API responses**; only `offline.html` + its icon for failed navigations.
  Registered in `pages/_app.js`, production builds only.
- `components/ui/InstallHint.jsx` (mounted once in the Dashboard return of `pages/index.jsx`): bottom banner after
  2.5 s. Chrome/Android gets a real Install button (`beforeinstallprompt`, captured at module load); iOS gets
  "Tap Share, then Add to Home Screen". Hidden in standalone mode; dismissal in `localStorage.midnite_install_hint_dismissed`.
  Styles `.ui-install` in `globals.css` (sits above the phone TabBar + safe area).
- `lib/push/client.js`: `pushSupported()`, `isStandalone()`, `getSubscription()`, `subscribePush(vapidPublicKey)`,
  `unsubscribePush()`. Client only; VAPID and sending live with the generator server code. iOS allows Web Push only
  inside the installed app (iOS 16.4+).
- ui-check: every screen pre-dismisses the banner; the `install` screen shows it (iPhone UA on phone, synthetic
  `beforeinstallprompt` on desktop).

## Notifications / Alerts
Per-device threshold alerts (email) evaluated by a scheduled heartbeat. **A "device" = an inverter (by `sn`).**

**Architecture (portable by design):** all vendor specifics end at a normalized **`DeviceSnapshot`**; rule
evaluation is a **pure function** over it (zero API knowledge), so the system would port to a different app by
swapping only the snapshot builder. The **trigger taxonomy is the single source of truth** that drives the UI
form, server validation, and the DB CHECK constraint together (they can't drift).

**Files:**
- `lib/notifications/triggers.js` — canonical trigger metadata (`TRIGGERS`, `TRIGGER_TYPES`, `triggerGroups()`).
  Isomorphic (imported by the UI **and** the server). The schema CHECK mirrors `TRIGGER_TYPES`; `alertrule_save`
  also validates against it at write time.
- `lib/notifications/snapshot.js` — `buildSnapshot(normalizedStatus)` → flat metric map (the portability boundary).
- `lib/notifications/engine.js` — `evaluateRule()` / `describeRule()` / `summarizeRule()`, **pure**.
- `lib/notifications/deliver.js` — `send()` channel wrapper (Resend email; **no-ops safely** if unconfigured) +
  branded message builders. Channel is abstracted for future SMS/push.
- `lib/notifications/server.js` — `evaluateNotificationsForDevice()` (entitlement → load rules → cooldown →
  daily cap → send → stamp `last_triggered_at` **only on success** → audit log), `persistSnapshot()`,
  `minutesSinceOnline()` (offline from the **snapshot time-gap**, never the API's health claim), `isEntitled()`.
- `lib/midniteServer.js` — frozen copies of the proven Midnite sign/login/post/normalize helpers, so the
  high-traffic `pages/api/midnite.js` stays untouched. (Source of truth for that logic is still `midnite.js`.)
- `pages/api/notifications/heartbeat.js` — shared-secret cron: per device → login → fetch → snapshot → persist →
  evaluate. `vercel.json` runs it every 5 min (`*/5 * * * *`).

**Triggers** (derived only from metrics this app exposes): battery SOC below/above, SOH below, battery temp above,
inverter temp above, house load above, grid import/export above, grid voltage above/below, **PV produced today
below** (time-gated, e.g. only after 18:00), and **device offline** (heartbeat gap).

**Proxy actions** (in `midnite.js`, before the Midnite-login step — DB/email only): `alertrules` (list + cap usage
+ `emailConfigured`), `alertrule_save` (create/update, validates trigger + account ownership), `alertrule_delete`,
`alerttest` (sends a sample to your account email — verifies delivery), `alertlog`.

**UI:** Settings → **Notifications** sub-tab (`NotificationsSettings`/`RuleForm` in `index.jsx`) — per-device rule
list with enable/disable/delete, an add-form generated from the trigger metadata, a **Send test** button, and a
"today: N/cap sent" line. Banner warns if email isn't configured yet (rules still save + evaluate).

**Schema** (idempotent, appended to `supabase/schema.sql` — **re-run after pulling**): `notification_rules`,
`notification_log`, `device_snapshots` (time-series for offline detection), `notification_quota` + the atomic
`notif_quota_increment()` RPC (daily cap), and `notification_digests` (now the live daily-digest config —
`send_hour`/`timezone`/`site_name`/`last_sent_date` columns added idempotently). All RLS-gated to the owning
user; all writes go through the service-role proxy + heartbeat/digest crons.

**Email transport (`lib/notifications/deliver.js`) — first configured wins:**
1. **SMTP** (`SMTP_HOST`/`SMTP_PORT`/`SMTP_USER`/`SMTP_PASS`, optional `SMTP_SECURE`) — any SMTP relay; **needs no
   domain verification**, so it's the pre-launch "send now" path. Gmail/Google Workspace: `SMTP_HOST=smtp.gmail.com`,
   `SMTP_PORT=465`, `SMTP_USER=you@floridasolardesigngroup.com`, `SMTP_PASS=<16-char Google App Password>` (requires
   2-Step Verification on the Google account; create at myaccount.google.com → Security → App passwords). Nodemailer
   is lazy-imported so it never reaches the client bundle.
2. **Resend** (`RESEND_API_KEY`) — used only if SMTP isn't set. Needs a **verified domain** to email arbitrary
   recipients; `onboarding@resend.dev` (the default From) only reaches your own Resend-account email. Note: the
   Resend sending domain is **independent of the app's host** — verify any domain you own (e.g.
   `floridasolardesigngroup.com`) and set `ALERTS_FROM_EMAIL`; the Vercel subdomain is irrelevant.

**Env vars (Vercel):** the transport vars above, plus
`ALERTS_FROM_EMAIL` (e.g. `Midnite Sentinel <alerts@yourdomain>`; for SMTP, Gmail rewrites the From to the
authed user unless it's an allowed Send-As alias; defaults to `SMTP_USER` then Resend's onboarding sender),
`CRON_SECRET` (protects the heartbeat; Vercel Cron sends it as `Authorization: Bearer`), optional
`ALERTS_DAILY_CAP` (default 50) and `NEXT_PUBLIC_APP_URL` (email link). **Entitlement** = all signed-in users
(centralized `isEntitled()` — flip to paid later without touching the engine). **Note:** sub-daily Vercel Cron
(e.g. `*/5`) needs a **Pro** plan (Hobby = daily only); on Hobby, point any external cron at
`/api/notifications/heartbeat` with the secret instead.

---

## Daily Digest (morning recap email)
A configurable per-user **daily digest** email that recaps **yesterday's** performance with charts. Built on top
of the notifications infra (same `deliver.js` transport — SMTP or Resend — + `CRON_SECRET`). **A "digest" = one config row per user**
(`notification_digests`, keyed `user_id,frequency='daily'`).

**Architecture (mirrors the alerts split — pure core, impure shell):**
- `lib/notifications/digest.js` — **pure** compute + render. `computeSiteDigest({siteName,dateStr,dayResponses,
  monthResponses,prevMonthResponses})` → a per-site model (KPIs, hourly profile, 7-day trend, comparisons);
  `renderDigestEmail({dateLabel,sites,totals,appUrl})` → `{subject,html,text}`; `sumTotals()`. **Charts are
  email-safe HTML tables + fixed-pixel-height `<div>` bars — NEVER inline SVG (Gmail strips SVG).** Reuses the
  `rollupProduction` identity (never trusts the broken `Production` field) and matches the app's chart palette.
- `lib/notifications/digestServer.js` — **impure** orchestration shared by the cron + the test action.
  `buildDigest({auth,dateStr,tz,siteFilter})` fetches per inverter and computes; `buildAndSendDigest({acct,to,tz,
  siteFilter,force})` does login→build→send. Timezone helpers (`yesterdayInTz`/`ymdInTz`/`hourInTz`). Caps a
  fleet digest at `MAX_SITES=12`; skips dead sites (no production/consumption/intraday). `force:true` (test)
  with no data still sends a friendly "delivery works, no data yet" note.
- `lib/midniteServer.js` — added `fetchSites` (installer terminaluserinfo / enduser GroupList→InverterList →
  `[{name,memberAutoId,serials}]`), `fetchDay` (`dayProductionAndConsumptionAreaTime`, WATTS), `fetchMonth`
  (`monthProductionAndConsumptionArea`, kWh) — frozen copies of the proxy logic.
- `pages/api/notifications/digest.js` — **hourly** cron (`vercel.json` → `0 * * * *`), `CRON_SECRET`-gated like
  the heartbeat. Sends to each enabled config whose `send_hour` == current hour **in its `timezone`** and whose
  `last_sent_date` ≠ today (idempotent). `?dry=1` previews which configs are due without sending.

**KPIs per site (yesterday):** Produced / Consumed / Exported / Imported (from the **month rollup** → matches the
app's Day==Month invariant), Peak PV (kW, from intraday), Self-sufficiency %, battery charged/discharged + SOC
range, plus **▲/▼ deltas vs the previous day and vs the 7-day average**. **Charts:** an hourly produced-vs-consumed
bar chart (intraday energy, kWh/hr) and a 7-day produced-vs-consumed trend; horizontal bars for SOC + self-suff.

**Proxy actions** (DB/login as noted, before the data-action login block): `digest_get` (config + `emailConfigured`),
`digest_save` (upsert config — enabled/send_hour/timezone/site_name; verifies account ownership), `digest_test`
(builds + sends a **real** digest to your account email **now**, `force:true`).

**UI:** Settings → **Notifications** → a **☀ Daily digest** card at the top (`DigestSettings` in `index.jsx`):
enable toggle, send-time (`hourLabel12`), timezone (`DIGEST_TZS`, preselects the browser tz if recognized),
coverage (All sites / current site), **Save** + **Send test digest**. Threshold alerts now sit below under a
"Threshold alerts" heading.

**Env vars:** reuses `RESEND_API_KEY` / `ALERTS_FROM_EMAIL` / `CRON_SECRET` / `NEXT_PUBLIC_APP_URL`. Same Pro-plan
caveat for sub-daily cron — the hourly digest cron is fine on Pro; on Hobby point an external hourly cron at
`/api/notifications/digest` with the secret.

---

## Deployment Rules

1. Never add `vercel.json` unless you know exactly why.
2. Never set `output: 'standalone'` in `next.config.mjs`.
3. Never set Root Directory in Vercel settings — the project IS the root.
4. Framework preset in Vercel must be **Next.js**, not "Other".
5. After any Vercel settings change, redeploy from the Vercel dashboard.
6. Always hard refresh (Cmd+Shift+R) after a new deployment.

---

## Working with Claude Code

Claude Code (CLI) can read and write files directly in the project directory. No need to use `/mnt/user-data/outputs/` or manual `cp` steps. Claude commits and pushes directly via git.

**After every code change, Claude must automatically commit and push to GitHub without waiting to be asked.**
**Deploy = push to `master`** (Vercel deploys `master` to production). If the session put you on a feature
branch, merge it into `master` and push `master` yourself (Jason's standing permission, 2026-11-11). Never hand
Jason a merge command. Use a clear commit message summarizing what changed. Vercel deploys automatically on push.
