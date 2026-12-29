# SignPath Foundation Setup for `hsocial`

This directory stores the SignPath **Artifact Configuration** XML definitions and setup checklist used by [`.github/workflows/desktop-release.yml`](../workflows/desktop-release.yml) to sign Windows release binaries and installers for free through the **SignPath Foundation** open-source program.

## 1. Before Applying (Repository & Account Prerequisites)

- [x] OSI-approved license without commercial dual-licensing: **GNU AGPL-3.0** (`LICENSE`).
- [x] Public Code Signing Policy published at [`CODE_SIGNING_POLICY.md`](../../CODE_SIGNING_POLICY.md) (and Chinese translation at [`docs/zh-CN/code-signing-policy.md`](../../docs/zh-CN/code-signing-policy.md)).
- [x] Visible **Code signing policy** links on GitHub README (`README.md`) and website (`hsocial.app` footer + `/download` + `/privacy`).
- [x] Public Privacy Policy at `https://hsocial.app/privacy` disclosing the anonymous update check.
- [ ] Push these changes to `master` and deploy updated `website/dist/` to `https://hsocial.app`.
- [ ] Ensure GitHub 2FA / MFA is enabled on `@honestTai`.

## 2. Submit the SignPath Foundation Application

Apply at **[https://signpath.org/apply](https://signpath.org/apply)** with:

| Field | Value |
| --- | --- |
| **Project Name** | `hsocial` |
| **Repository URL** | `https://github.com/honestTai/hsocial` |
| **Website / Download Page** | `https://hsocial.app` / `https://hsocial.app/download` |
| **Open Source License** | `GNU Affero General Public License v3.0 (AGPL-3.0)` |
| **Code Signing Policy URL** | `https://github.com/honestTai/hsocial/blob/master/CODE_SIGNING_POLICY.md` |
| **Privacy Policy URL** | `https://hsocial.app/privacy` |
| **Build System & Workflow** | GitHub Actions (`windows-latest`), `.github/workflows/desktop-release.yml` |
| **Artifacts to Sign** | `hsocial-desktop.exe`, `runtime/remote-desktop.exe`, `hsocial_<ver>_x64-setup.exe` (NSIS), `hsocial_<ver>_x64_en-US.msi` (MSI) |
| **Team Structure** | Single maintainer (`@honestTai`) holding Committer/Reviewer/Approver roles with MFA enforced on GitHub & SignPath and manual approval required for every release signing request. |

## 3. Configure SignPath Dashboard (After Approval)

1. Install the **SignPath GitHub App** on `honestTai/hsocial` and register `github.com` as a Trusted Build System in your SignPath organization.
2. Create a Project with slug **`hsocial`** (or set a custom slug in GitHub repository variable `SIGNPATH_PROJECT_SLUG`).
3. Create **two Artifact Configurations** in the SignPath project using the exact XML files in this directory:
   - Slug **`windows-binaries`** → paste [`artifact-configuration-binaries.xml`](artifact-configuration-binaries.xml)
   - Slug **`windows-installers`** → paste [`artifact-configuration-installers.xml`](artifact-configuration-installers.xml)
4. Create **two Signing Policies** mapped to the project:
   - Slug **`test-signing`**: uses SignPath's test certificate, automatic approval (for dry-run CI verification).
   - Slug **`release-signing`**: uses the SignPath Foundation certificate, **require manual approval** by `@honestTai`, restricted to trusted builds from `.github/workflows/desktop-release.yml`.
5. Create a dedicated SignPath CI user (Submitter role only, no Approver privilege) and generate an API token.

## 4. Configure GitHub Repository Secrets & Variables

In **GitHub → `honestTai/hsocial` → Settings → Secrets and variables → Actions**:

- **Secrets**
  - `SIGNPATH_API_TOKEN`: API token for the SignPath CI Submitter user.
- **Variables**
  - `SIGNPATH_ORGANIZATION_ID`: SignPath organization UUID.
  - `SIGNPATH_PROJECT_SLUG`: `hsocial` (optional; defaults to `hsocial` in the workflow).

## 5. First Test Run & Go-Live Checklist

1. Run **Actions → `desktop-release` → Run workflow** with `signpath_policy = test-signing`.
2. Confirm both two-stage signing steps (`windows-binaries` → `tauri bundle --no-sign --no-binary-patching` → `windows-installers`) succeed and download the `hsocial-release-windows_x64` artifact to inspect signatures.
3. For your first real signed release, run **`desktop-release`** with `signpath_policy = release-signing`, approve the two signing requests in the SignPath console, and verify `signtool verify /pa /v` passes in CI.
4. Update the status line in `CODE_SIGNING_POLICY.md`, `docs/zh-CN/code-signing-policy.md`, `README.md`, `README.zh-CN.md`, and `website/src/copy.json` from **Pending approval** to **Active**.
5. After publishing each signed release, submit the installer once to [Microsoft Security Intelligence (Developer Submission)](https://www.microsoft.com/en-us/wdsi/filesubmission) to accelerate SmartScreen reputation.
