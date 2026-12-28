# License for `electron/native/localization-helper`

This directory contains the standalone command-line helper (`LocalizationHelper.exe` and its accompanying native source files) used for Path of Exile international client localization.

## Process Isolation Boundary

This component is built and executed as an **independent child-process CLI tool**, communicating with the main Electron application strictly over process boundaries (standard I/O / local pipes). It is not statically or dynamically linked into the main application binary.

The main application is licensed separately under the **PolyForm Noncommercial License 1.0.0** (`PolyForm-Noncommercial-1.0.0`); see the repository root [`LICENSE.md`](../../../LICENSE.md).

## Component Licenses

1. **`LocalizationHelper.exe` and C# helper sources (`*.cs`, `LocalizationHelper.csproj`, `libs/*.csproj`)**:
   - Because this component links against `LibBundle3`, `LibGGPK3`, and `LibBundledGGPK3` (`aianlinb/LibGGPK3`, licensed under `AGPL-3.0-or-later`), this standalone helper component and its source code in this directory remain licensed under the **GNU Affero General Public License v3.0 or later (`AGPL-3.0-or-later`)**.
2. **`CodecBridge.cpp` and compiled `oo2core.dll`**:
   - Because `CodecBridge.cpp` links against `powzix/ooz` (licensed under `GPL-3.0-or-later`) to build the open-source ABI adapter `oo2core.dll` (not the proprietary Oodle binary), `CodecBridge.cpp` and `oo2core.dll` remain licensed under the **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)**.

## Complete License Texts & Source Reproduction

- Full upstream license texts are distributed alongside the compiled helper in `.runtime/localization-helper/` (and packaged under `resources/localization-helper/`):
  - `LibBundle3-LICENSE.txt` (`AGPL-3.0-or-later`)
  - `LibGGPK3-LICENSE.txt` (`AGPL-3.0-or-later`)
  - `ooz-LICENSE.txt` (`GPL-3.0-or-later`)
- Exact pinned upstream commits, checksums, and reproducible build instructions are documented in [`THIRD_PARTY_NOTICES.md`](../../../THIRD_PARTY_NOTICES.md) and [`scripts/buildLocalizationHelper.ps1`](../../../scripts/buildLocalizationHelper.ps1).
