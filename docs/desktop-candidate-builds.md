# Kria Remote Control: cross-platform candidate builds

The repository contains `.github/workflows/desktop-candidate.yml`, a manual
GitHub Actions workflow for unsigned **candidate** builds on Linux x86-64,
Windows x86-64, macOS Apple silicon and macOS Intel. It runs the frontend and
Rust tests, builds the native installer on each runner, and keeps each result
as a short-lived workflow artifact. It does not publish to GitHub Releases or
sign an updater package. The workflow requires a committed branch and an actual
Actions run; parsing it locally is not proof that any runner succeeded.

Before promoting a desktop version, require all four matrix targets to pass,
test installed apps and deep-link registration on each supported OS, and
validate online and offline upgrades from the supported 1.0.0 baseline. Test
the board App compatibility handshake and exclusive-client takeover separately.
Verify the operating-system versions and processor architectures that will be
supported rather than inferring them from successful compilation.

The final release still needs correctly managed updater signing, protected
signing keys, correctly bound metadata, verification on installed 1.0.0
clients, and native code signing/notarization where applicable. Never embed a
private key or GitHub access token in the source tree, artifacts or client.
Windows and macOS candidates produced without platform signing are not
equivalent to production distributable installers. Board-App and manager
release versions are independent from the desktop candidate matrix.

Linux AppImage deep-link registration is performed on application startup;
moving an AppImage requires re-registering it from its new location. The
first link cannot reliably detect a missing installation, so the manager
retains an explicit download link and manual connection details.
