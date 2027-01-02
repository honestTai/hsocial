# Microsoft Store Free MSIX Distribution Guide (`hsocial`)

Microsoft Store offers **$0 developer registration** (both individual and company accounts) and **free Microsoft Store code signing** for **MSIX** packages. Users installing `hsocial` from Microsoft Store get a Microsoft-signed package with **zero Windows Defender SmartScreen warnings** and automatic Store updates.

## 1. Free Developer Onboarding (5 minutes)

1. Open **[https://storedeveloper.microsoft.com](https://storedeveloper.microsoft.com)** and click **Get started** (**开始使用**).
2. Sign in with your Microsoft Account (MSA) and choose **Individual developer ($0)**.
3. Complete government photo ID + selfie identity verification on your phone.
4. Once redirected to **Partner Center**, create a new app and reserve the name **`hsocial`** (or your preferred listing name).
5. Open **Product management → Product Identity** in Partner Center and copy:
   - **Package/Identity/Name** (e.g. `12345honestTai.hsocial`)
   - **Package/Identity/Publisher** (e.g. `CN=XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX`)
   - **Package/Properties/PublisherDisplayName** (must match Partner Center exactly)

- **Status**: **Live in Microsoft Store** (`https://apps.microsoft.com/detail/9N063TMS0VHH`)
- **Store ID**: `9N063TMS0VHH` (`https://apps.microsoft.com/detail/9N063TMS0VHH`)
- **Package/Identity/Name**: `honestTai.hsocial`
- **Package/Identity/Publisher**: `CN=F618252C-5882-45E9-B94C-ED27C2FC6769`
- **Package/Properties/PublisherDisplayName**: `honestTai`
- **Package Family Name (PFN)**: `honestTai.hsocial_8c8ncb4x3cesm`

## 2. Configure GitHub Actions Variables

In **GitHub → `honestTai/hsocial` → Settings → Secrets and variables → Actions → Variables**, set:

- `MSIX_IDENTITY_NAME` = `honestTai.hsocial`
- `MSIX_PUBLISHER` = `CN=F618252C-5882-45E9-B94C-ED27C2FC6769`
- `MSIX_PUBLISHER_DISPLAY_NAME` = `honestTai`

## 3. Build the Store-Ready `.msix` Automatically in CI

Run **Actions → `desktop-release` → Run workflow**:
- The `windows_x64` job builds `hsocial-desktop.exe` + bundled `runtime/` (Node.js v24 + native `remote-desktop.exe`), stages `AppxManifest.xml` (`runFullTrust` + `hsocial://` protocol) and all VisualElements PNGs from `desktop/src-tauri/installer/msix/Assets/`, and packs `hsocial_<version>_x64.msix` using Windows SDK `makeappx.exe`.
- Download the `hsocial-release-windows_x64` artifact and upload the `.msix` directly to Partner Center (do **not** self-sign — Microsoft Store signs it automatically upon certification).

## 4. Partner Center Submission Notes (`runFullTrust`)

Because `hsocial` uses `<rescap:Capability Name="runFullTrust" />` to orchestrate local AI coding CLIs, PTY terminals, and hardware remote desktop:

- **Privacy Policy URL**: `https://hsocial.app/privacy`
- **Notes for Certification (copy-paste template)**:
  > hsocial is an open-source (MIT) local-first developer workbench for running local AI coding CLIs (such as Claude Code, Codex, and GitHub Copilot CLI), local terminals, and end-to-end encrypted multi-device workflows. `runFullTrust` is required so the app can spawn its bundled Node.js runtime, invoke user-installed developer CLI tools on the local filesystem, and launch the native Windows DXGI/Media Foundation remote desktop helper when explicitly enabled by the user. Source code is publicly auditable at https://github.com/honestTai/hsocial.
