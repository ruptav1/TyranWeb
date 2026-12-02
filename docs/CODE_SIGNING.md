# Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).

## What is signed

- `TyranWeb.exe` in each release zip (`TyranWeb-<version>-win-x64.zip`), built from this repository's
  source by GitHub Actions on GitHub-hosted runners ([.github/workflows/windows.yml](../.github/workflows/windows.yml)),
  with the artifact configuration in [.signpath/artifact-configuration.xml](../.signpath/artifact-configuration.xml).
  Nothing built anywhere else is signed.
- The other program files in the zip come from [Electron](https://www.electronjs.org/) as it ships
  them (`ffmpeg.dll`, `vulkan-1.dll`...). They are upstream files and are not signed by this project;
  the ones Microsoft signed keep Microsoft's signature.
- Releases made before SignPath Foundation approved the project are not signed.

Every signing request is approved by hand in SignPath before it is signed.

## Team roles

- Committers and reviewers: [Ruptav1](https://github.com/ruptav1)
- Approvers: [Ruptav1](https://github.com/ruptav1)

Changes from anyone else (pull requests) are reviewed by a committer before they are merged. All
team members use multi-factor authentication on GitHub and SignPath.

## Privacy

TyranWeb sends nothing to its developer and has no telemetry. What it connects to by itself, and
how to turn each one off, is in the [privacy policy](PRIVACY.md).

## Checking a download

- Right-click `TyranWeb.exe` → Properties → Digital Signatures: the signer is SignPath Foundation.
- Each release has a `.sha256` file with the SHA-256 of its zip.
