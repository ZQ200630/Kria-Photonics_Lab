# Releasing Kria Remote Control updates

The public update address is the `desktop-stable` release in `ZQ200630/kria-updates`; 1.0 clients already embed that address. A release needs Linux x86-64, Windows x86-64, macOS x86-64 and macOS Apple Silicon artifacts built from the same reviewed version and commit. The Linux build runs on Ubuntu 22.04 to support its glibc 2.35; building on a newer host can silently create an AppImage that fails on older distributions. Native operating-system signing/notarization and the updater's signature are separate.

1. Increment the version consistently in the desktop package, lockfiles, Cargo package, and Tauri configuration. Run the frontend, Rust and packaging tests. Run the manually dispatched cross-platform build and inspect its four results.
2. Download all four workflow artifacts into a private staging directory. Run `tauri_control_console/tools/prepare_signed_release.py --help` and provide that directory, the expected version, the local Node/Tauri CLI paths and the protected desktop private-key path. The tool does not upload or install packages. It checks the expected platform artifacts and macOS bundle versions, signs each update with its version, writes `latest.json`, and creates one offline `.kria-update` per platform. Never commit or publish the private key.
3. Verify all four generated signatures with the application's configured public key, test the Linux offline update on a disposable AppImage, and smoke-test actual platform installers/updates where the relevant OS is available. A successful cross-compilation is not native acceptance. Verify the signing-key backup separately; losing the private key prevents existing clients from trusting new releases.
4. Upload the **versioned** signed artifacts and offline files first, along with the standard installers and checksums. Only after every asset is present and verified, update `latest.json` in the `desktop-stable` release to point at the new version. Keep the previous version's assets and a copy of its manifest for recovery. Verify the published feed by running the ignored `production_online_feed_downloads_signed_update` test against an older baseline. This manual publication step is deliberate: a tag push must not silently create an unsigned release in the source repository.

On Linux, in-app updates currently require an AppImage; DEB/RPM packages are installed or upgraded separately. The `.kria-update` contains a full platform bundle, not a binary delta. Preserve the board-connection/acquisition safety gate when changing the updater. The `desktop-stable` tag has also been used for explicitly labelled previews; never infer production qualification from the tag name alone.

The unsigned macOS preview DMGs contain `README-START-HERE.txt` with the
scoped first-launch quarantine command and a checksum reminder. Add the guide
before any future DMG signing and notarization; modifying a signed DMG afterward
would invalidate its signature.
