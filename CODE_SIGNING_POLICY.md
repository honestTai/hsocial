# Code Signing Policy

**English** · [简体中文](docs/zh-CN/code-signing-policy.md)

This policy documents how official `hsocial` binaries and installers are built, signed, and verified.

## Current Signing Status by Platform

- **macOS (Apple Developer ID)**: Signed and notarized via Apple `notarytool` in official releases.
- **Windows — Microsoft Store (MSIX, `runFullTrust`)**: **Live in [Microsoft Store](https://apps.microsoft.com/detail/9N063TMS0VHH)** (`9N063TMS0VHH`, see [.github/msix/README.md](.github/msix/README.md)). Official `.msix` packages are built on GitHub-hosted `windows-latest` runners and submitted to Microsoft Store, where Microsoft signs certified Store packages with Microsoft's official Store certificate so users install with zero SmartScreen warnings and automatic updates.
- **Windows — Direct GitHub Releases (`.exe` / `.msi`)**: Currently unsigned open-source builds accompanied by `SHA256SUMS.txt` and Ed25519-signed update manifests. Until direct `.exe`/`.msi` builds carry an Authenticode certificate, Windows Defender SmartScreen may display an unrecognized-app prompt.
- **Release Update Manifests & Checksums**: Every official release publishes `SHA256SUMS.txt` and an Ed25519-signed update manifest (`HSUPD1`).

## What Is Packaged & Signed

Official Windows release artifacts compiled from this public repository:

- Core desktop executable: `hsocial-desktop.exe`
- Native Windows 4K remote desktop helper: `runtime/remote-desktop.exe`
- Microsoft Store package: `hsocial_<version>_x64.msix` (`runFullTrust` + `hsocial://` protocol; signed by Microsoft upon Store certification)
- Direct Windows installers: `hsocial_<version>_x64-setup.exe` (NSIS) and `hsocial_<version>_x64_en-US.msi` (WiX MSI)

### Exclusions

- Bundled upstream third-party runtimes (such as the official Node.js `node.exe`, which retains its upstream OpenJS Foundation signature) and third-party native addons/scripts are not re-signed under this policy.
- Development builds, pull request test artifacts ([.github/workflows/desktop-windows.yml](.github/workflows/desktop-windows.yml)), and binaries built on local developer machines are never published as official Store or release packages.

## Build Process & Provenance

- **Automated Public CI Only**: All official Windows packages are built from the public `honestTai/hsocial` repository on GitHub-hosted `windows-latest` runners via [.github/workflows/desktop-release.yml](.github/workflows/desktop-release.yml).
- **MSIX Packaging**: Store-ready `.msix` payloads are staged and packed by [desktop/scripts/pack-msix.mjs](desktop/scripts/pack-msix.mjs) using Microsoft Windows SDK `makeappx.exe` with VisualElements assets under `desktop/src-tauri/installer/msix/Assets/`.
- **Optional Future Authenticode Signing**: The release workflow also supports optional two-stage Authenticode signing via SignPath (`.github/signpath/`) if the project is later onboarded to an open-source signing foundation.

## Team Roles & Responsibilities

`hsocial` is an independent open-source project under the **MIT** license maintained by a single maintainer:

- **Maintainer / Committer / Release Publisher**: [`@honestTai`](https://github.com/honestTai) — maintains source code, reviews community pull requests, triggers release workflows, and submits Store releases.
- **Security Controls**: Multi-Factor Authentication (MFA) is enforced on GitHub, Apple Developer, and Microsoft Partner Center release accounts.

## Privacy Policy & Network Behavior

Full privacy policy: **[https://hsocial.app/privacy](https://hsocial.app/privacy)**.

`hsocial` is local-first software with no cloud user accounts, no advertising SDKs, no third-party analytics, and no behavioral telemetry. This program does not transfer personal data, source code, prompts, or credentials to external networked systems unless specifically requested or configured by the user or operator, with the following transparent network disclosures:

- **Anonymous Update Check**: On desktop launch or manual check, `hsocial` performs a read-only HTTPS request to `https://hsocial.app/api/updater/latest.json` to fetch the Ed25519-signed release metadata (no account identifier, telemetry payload, or personal data is sent; can be disabled in settings).
- **User-Initiated Connections Only**: All other network traffic — including LAN/Tailscale or self-hosted Noise IK relay pairing, third-party AI model provider APIs, optional official marketplace plugin downloads, and optional user-configured Google Workspace OAuth — occurs strictly when explicitly configured or triggered by the user.

## Verification

Users can verify official Windows downloads in two ways:

1. **Microsoft Store Signature** (for Store MSIX installs): Installed and verified automatically by Windows via Microsoft's official Store certificate.
2. **SHA-256 Checksums** (for GitHub Releases `.exe` / `.msi`): Compare the file hash against `SHA256SUMS.txt` published alongside the corresponding release at [GitHub Releases](https://github.com/honestTai/hsocial/releases).

## Security & Vulnerability Reporting

See [SECURITY.md](SECURITY.md) for our cryptographic trust boundaries and private vulnerability reporting process, or contact `sponsor@hsocial.app`.
