<div align="center">
  <p><a href="./README.md">简体中文</a> | <strong>English</strong></p>
  <img src="src/assets/images/LOGO-dark.png" width="104" alt="PoE Helper Logo">
  <h1>PoE Helper (流放助手)</h1>
  <p>A Windows desktop companion for Path of Exile (International &amp; CN servers · Source-Available · Free for Non-Commercial Use)</p>

  <p>
    <img alt="Windows 10/11 x64" src="https://img.shields.io/badge/Windows-10%20%7C%2011%20x64-0078D6?logo=windows">
    <img alt="Servers: International & CN" src="https://img.shields.io/badge/Servers-International%20%7C%20CN-10B981">
    <img alt="License: PolyForm Noncommercial 1.0.0" src="https://img.shields.io/badge/License-PolyForm--Noncommercial--1.0.0-orange">
  </p>

  <p>
    <a href="https://poetool.cn"><strong>Website</strong></a>
    ·
    <a href="https://github.com/szb-66/POE-TOOL-MX/releases/latest"><strong>GitHub Releases</strong></a>
    ·
    <a href="https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases"><strong>CNB Mirror</strong></a>
    ·
    <a href="https://space.bilibili.com/268636758"><strong>Bilibili</strong></a>
    ·
    <a href="https://qm.qq.com/q/mneeHU1Vfw"><strong>QQ Group</strong></a>
  </p>
</div>

> [!IMPORTANT]
> This is an unofficial, community-maintained tool and is not affiliated with Grinding Gear Games or Tencent. Several optional features simulate mouse/keyboard input, and the optional Chinese localization modifies local game files. Review and comply with Path of Exile's Terms of Service before using any feature; you remain solely responsible for how you use it.

## Overview

**PoE Helper** is a self-contained Windows desktop toolkit for **Path of Exile**, supporting both the **International server** (Steam and Standalone clients, in English, Traditional Chinese, or managed Simplified Chinese) and the **CN server** (Tencent WeGame). The installer bundles its entire runtime—no separate Python or Node.js installation is required.

- **Isolated Dual-Server Profiles**: Account sessions, leagues, screen calibrations, and business state are stored separately per server while sharing general themes, hotkeys, and core preset libraries, with one-click switching.
- **Zero-Restart Cloud Rule Hot-Updates**: Item parsing, stat matching, localization reverse-mapping, and trade catalog patches are delivered as independent incremental bundles—verified offline with Ed25519 signatures, executed in an isolated sandbox, and automatically rolled back to built-in rules on error so new affixes and currencies work without reinstalling.
- **Safety Guards & On-Demand Elevation**: Automation routines verify game foreground state, calibration, and currency readiness before acting, and can be halted immediately at any time with the global emergency stop hotkey (default `Alt+3`, cannot be cleared). The app runs unprivileged by default and uses a separate helper only when interacting with an elevated game process.

---

## Key Features

### 1. PoE-Native In-Game Overlays & Hover Price Check

- **Hover Price Check Overlay**: Point at any item in-game and press your hotkey to query live official trade listings. The overlay uses PoE-native dark textures, currency icons for prices and Thaumaturgic Dust, prefix/suffix grouping, and native `Alt`-style details. Supports equipment, gems, divination cards, currency, and Foulborn/special uniques, with online/age filters, Divine/Chaos conversion, pinned mods, learned mod-selection habits, and one-click whisper copying (never sends whispers or buys automatically).
- **Full Native Overlay Suite**: All in-game overlays share a unified PoE-native style with global and per-overlay font scaling—including the Price Check overlay, compact single-line Map Timer, Crafting/Rolling progress overlay, horizontal Campaign & Gem Checklist overlay, Map Mechanic feedback overlay, and floating action buttons for stash dump, stash/Bestiary pickup, vendor recipes, Faustus repricing, and Sanctum.

### 2. Path of Building (PoB) Diagnostics, Optimization & Launcher

- **Dual-Mode PoB Launcher & Updater**: Install, update, and launch **Path of Building Community Fork** (supporting both Portable and Official Installer layouts in pure English) alongside **PoeCharm** from a single directory, with automatic build backup before updates and rollback on failure.
- **Character Export**: Fetch your own or public characters (International or CN) with gear, gems, passives, and jewels to generate PoB import codes (compatible with both English and Chinese clients).
- **Build Diagnostics & Upgrade Advisor**: Supports both **Local Headless PoB** and **Online PoB** calculation modes. Runs build health checks (resistances, defenses, auras, combat config, and minion survivability), compares against reference PoBs, optimizes passives, anoints, gems, Watcher's Eye, and Timeless Jewels (using a local pre-extracted LUT cache), and offers **live trade upgrade simulations** plus **self-crafting recommendations**.

### 3. Offline Crafting Simulator, Optimal Path Planner & Assisted Crafting

- **Dual-Server Offline Crafting Simulator & Optimal Path Planner**: Works for both International and CN servers (supports clipboard import from English and managed Chinese clients, and exports back to PoB or game item text). Features an exact optimal-path engine and value-for-money mode, **target affix match pools** (`AND + COUNT` linked to official trade pricing to compare crafting vs. buying), and **dual-mode Kingsmarch Recombinator** (manual simulation and automated optimal pathing). Covers base currencies, Essences, Fossils, Harvest, Eldritch, Influence, Veiled, Beastcraft, Corrupted crafts, and Crafting Bench.
- **Assisted Item Crafting & Map Rolling**: Single-item or inventory batch crafting (Alteration/Augmentation/Regal/Scour, Chaos, Alchemy, smart Exalted Orb, Essences, Harvest, Eldritch implicits, sockets, links, colors) with adaptive operation timing; automated Atlas Map and Heist Contract/Blueprint rolling with blacklist, required-mod, and whitelist rules, dual-tier T1–T16 / T17 probability estimates, optional Exalt/Vaal finishing, and auto-stash.

### 4. Combat & Mapping Assist

- **Visual Flask Bar Auto-Flask**: Monitors the progress bar under each of the **5 flask slots**, supporting independent triggers and **A/B group rotation**, with automatic alignment and manual fine-tuning.
- **Passive Life/Mana & Active Key Triggers**: Monitors life/mana globes for automatic recovery, supports customizable active key trigger loops and one-key portal, and automatically pauses in safe zones (towns, hideouts, Sanctum foyer, loading screens, disconnects) or while holding `Ctrl`, `Alt`, or `Win`.
- **Multi-Card Map Mechanic Rolling**: Hovering over Strongboxes, Harvest plots, and similar mechanics recognizes multiple on-screen cards simultaneously, highlights matches in place, and stops automatically if currency runs out or an item is corrupted.

### 5. Map Tracker, Stash Utilities, Valuation & Trade

- **Map Tracker & Profit Analytics**: Unified toggle controls per-map timers, portal/death tracking, and loot attribution on stash dump; configure per-map costs to inspect gross/net profit, divine/hour, filtered run history, and CSV export.
- **Fast Stash Dump & Multi-Source Auto-Pickup**: Visual empty-slot detection and adaptive high-speed stash dumping (with locked slots, protection blacklist, and multi-slot footprint handling), plus highlighted stash pickup, **Kingsmarch** reward pickup, **Bestiary** automated beast-orb sealing & pickup, and **Vendor Recipe** tracking/pickup (including Chaos Recipe).
- **Dual-Server Stash Valuation & Market Insights**: Track stash net worth over time and browse high-value crafting bases with alteration cost estimates and live trade verification. On the **International server**, compares Divine vs. Chaos exchange pairs via `poe.ninja` for selling advice; on the **CN server**, uses the CN price database to flag Faustus orderbook anomalies (depressed bids, inflated asks, inverted books, thin depth).
- **Faustus Batch Repricing**: Detects the in-game Faustus merchant panel to display a native floating control bar, repricing listings by price tier while skipping locked items and withdrawing items below a threshold.

### 6. Campaign Overlay, Sanctum Planner & Utility Tools

- **Horizontal Campaign Overlay & Gem Checklist**: Auto-advances via client log zone transitions with per-act split timing, a slim "current step only" banner mode, collapsible purchased gems, and multiple leveling/skill presets.
- **Forbidden Sanctum Planner**: Recognizes floor maps, room types, rewards, boons, and afflictions to recommend optimal paths via a live in-game overlay.
- **Regex Generator & Quick Tools**: Visual builder for Vendor, Map, and Bestiary search regexes (validates the 250-character game limit; supports English and managed Chinese); customizable community tool directory and `Ctrl+K` quick launcher.

### 7. Optional International Localization & Environment Checks

- **International Client Localization (Optional)**: For Chinese-speaking players on the International server, supports both **Steam** and **Standalone** clients with a shared dictionary—one-click switch between Simplified Chinese, official Traditional Chinese, backup restore, or clean reset to English, plus third-party patch residual diagnostics. In-game trade site translation is available for the Steam client.
- **Read-Only Affix & Graphics Mod Detection**: Performs a neutral, read-only check on the dashboard for modified affix text or graphics/INI tweaks that could affect price checks or visual rolling. Displays a dismissible factual notice without altering files or blocking any feature.

---

## Server & Client Support

| Item | Supported |
| --- | --- |
| Operating System | Windows 10 / Windows 11 (64-bit) |
| International Server | Steam client & Official Standalone client (English / Traditional Chinese / Managed Simplified Chinese) |
| CN Server | Tencent WeGame client (Simplified Chinese) |
| Display Mode | **Windowed** or **Windowed Fullscreen** (Exclusive Fullscreen is not supported) |
| Resolution & DPI | Common resolutions (1080p–4K), 100% / 125% / 150% / 200% Windows scaling, multi-monitor |
| Not Supported | 32-bit Windows, Windows ARM64, macOS, Linux, Exclusive Fullscreen |

> **Notes on regional differences & UI language**:
> - Nearly all core modules work on both International and CN servers. **CN-specific features** include the CN trade price database, Faustus CN orderbook risk checks, and the archived legacy S30 league tools (Charts & Everflame). **Optional Chinese game localization** applies only to the International client (with in-game market translation limited to Steam).
> - The desktop application UI is currently in Chinese, while item parsing, trade queries, crafting clipboard import/export, regex generation, and PoB integration natively support the English International client.

---

## Screenshots

> App UI screenshots are shown in Chinese; full English game client parsing, trade lookup, crafting import, and PoB workflows are built in.

| Dashboard & Quick Session | Hover Price Check & Mod Learning |
| --- | --- |
| ![Dashboard & Quick Session](website/assets/screenshots/dashboard.png) | ![Hover Price Check & Mod Learning](website/assets/screenshots/price-check.png) |
| **PoB Launcher & Character Export** | **Offline Crafting Simulator** |
| ![PoB Launcher & Character Export](website/assets/screenshots/pob-export.png) | ![Offline Crafting Simulator](website/assets/screenshots/craft-planner.png) |
| **Atlas Map Rolling** | **International Client Localization** |
| ![Atlas Map Rolling](website/assets/screenshots/map.png) | ![International Client Localization](website/assets/screenshots/localization.png) |

---

## Download, Installation & Quick Start

### Install & Verify

1. Download the latest installer `PoE-CN-Helper-<version>-win-x64-setup.exe` from **[GitHub Releases](https://github.com/szb-66/POE-TOOL-MX/releases/latest)**, **[poetool.cn](https://poetool.cn)**, or the **[CNB Mirror](https://cnb.cool/Auto-Tool-MX/POE-TOOL-MX/-/releases)**.
2. *(Optional)* Download `SHA256SUMS.txt` from the release page and verify the checksum in PowerShell:
   ```powershell
   Get-FileHash .\PoE-CN-Helper-<version>-win-x64-setup.exe -Algorithm SHA256
   ```
3. Run the installer. All runtime dependencies are bundled. Because releases are not signed with a commercial certificate, Windows SmartScreen may show a warning—after verifying the download source and checksum, click **More info → Run anyway**.
4. Inside the app, use **Settings → System** for full app updates (GitHub or CNB source) or **Check Rule Updates** to pull incremental item-analysis rule updates without restarting.

### Quick Start

1. Launch Path of Exile in **Windowed** or **Windowed Fullscreen** mode.
2. Open PoE Helper and select **International** (or **CN**) in **Settings → General**. Sign in via the built-in browser session and pick your league if you plan to use Price Check, Stash Valuation, Vendor Recipes, or PoB Character Export.
3. Verify that the global emergency stop hotkey (default `Alt+3`) does not conflict with other apps.
4. Follow the on-screen calibration guide for the modules you want to use, and test any automation on low-value items first to confirm click alignment.

---

## Local Development & Testing

### Prerequisites

- Windows 10 / Windows 11 (64-bit)
- Node.js (LTS recommended, ES Modules enabled)
- Local Python environment if running or debugging vision/automation scripts locally (release packaging prepares the embedded runtime via `npm run runtime:prepare`)

### Commands

```powershell
# Install dependencies
npm install

# Run Vite + Electron desktop app in development mode
npm run electron:dev

# Run Vite frontend dev server only
npm run dev

# Build renderer bundle (outputs to dist/)
npm run build

# Build Windows x64 NSIS installer
npm run electron:build

# Run fast regression tests
npm run test:fast

# Run full test suite
npm test
```

> For dual-server architecture notes and startup benchmarks, see [docs/server-mode.md](docs/server-mode.md) and [docs/development-startup.md](docs/development-startup.md) (in Chinese).

---

## Community & Feedback

- **Website**: [https://poetool.cn](https://poetool.cn)
- **Videos & Guides**: [Author's Bilibili Channel](https://space.bilibili.com/268636758)
- **Community Chat**: [QQ Group](https://qm.qq.com/q/mneeHU1Vfw)
- **Bug Reports & Suggestions**: Use the in-app **Settings → Feedback** panel (supports attaching sanitized diagnostics) or open a GitHub Issue.

---

## Privacy, Safety & Disclaimer

### Telemetry & Data Handling

When usage telemetry is enabled in release builds, hotkey registration/recovery failures and trigger exceptions are counted separately. If dispatching or handling a received hotkey throws an exception, the app records an event ID, timestamp, client version, built-in feature identifier, and error category (queued locally when offline). Actual keystrokes, user inputs, and raw exception messages are never uploaded, and missed hotkeys cannot be detected.

When usage telemetry is enabled in release builds, failed game-detection events record a timestamp, event ID, client version, triggering feature, process-match result, and window state. On successful detection, up to 8 executable filenames that exactly match the built-in game allowlist may be included (which can include clients from another server). Offline events are queued locally and retried later. Full process lists, unrelated process names, file paths, command lines, PIDs, and window titles are never uploaded.

- **Local-Only Credentials**: Login sessions, cookies, and personal configurations stay strictly in `%APPDATA%\流放助手` and are never uploaded or written to diagnostics.
- **Sanitized Diagnostics**: Exported or attached diagnostic bundles automatically scrub account names, cookies, emails, IP addresses, and full local file paths.
- **No Automated Trading Actions**: Price Check only displays public listings and copies whisper text; it never sends whispers, buys, or lists items for you.
- **Protect Sensitive Files**: Never share screenshots or files containing `POESESSID`, cookies, or raw configuration files in public chats or issues.

### Disclaimer

This software is provided "as is", without guarantee of continuous compatibility with every game patch, trade API change, hardware configuration, or antivirus product. Back up your configuration and protect valuable items before using any automated feature.

---

## License

- **Main Application**: Licensed under **[PolyForm Noncommercial 1.0.0](LICENSE.md)** (**Source-Available · Free for Non-Commercial Use**). Free for personal use and study; any commercial use, paid redistribution, or commercial bundling is strictly prohibited without separate written authorization from the author.
- **Standalone Subprocess Helper**: [`electron/native/localization-helper/`](electron/native/localization-helper/) runs in a separate process isolated from the main application and remains separately licensed under **AGPL-3.0 / GPL-3.0**.
- **Third-Party Notices**: Copyright and license notices for bundled runtimes, third-party dependencies, and public game data sources are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
