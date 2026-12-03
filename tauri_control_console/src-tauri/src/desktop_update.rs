use std::io::{Cursor, Read};
use std::sync::{atomic::{AtomicU64, Ordering}, Mutex};
use tauri_plugin_updater::{Update, UpdaterExt};

const MAX_METADATA: u64 = 64 * 1024;
const MAX_PACKAGE: u64 = 256 * 1024 * 1024;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdatePreview {
    id: u64,
    version: String,
    notes: Option<String>,
    source: &'static str,
    verified: bool,
}

enum Candidate {
    Online(Update),
    Offline(Update, Vec<u8>),
}

#[derive(Default)]
pub struct UpdateState {
    serial: AtomicU64,
    pending: Mutex<Option<(u64, Candidate)>>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Activity {
    Uninitialized,
    Idle,
    Unknown,
    Connected,
    Connecting { previous: PreviousActivity },
    Updating,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum PreviousActivity { Idle, Unknown, Connected }

pub struct ActivityGate(Mutex<Activity>);

impl Default for ActivityGate {
    fn default() -> Self { Self(Mutex::new(Activity::Uninitialized)) }
}

impl ActivityGate {
    fn initialize(&self, confirmed_safe: bool) -> Result<(), String> {
        let mut phase = self.0.lock().map_err(|_| "Device activity state unavailable")?;
        if *phase == Activity::Uninitialized {
            *phase = if confirmed_safe { Activity::Idle } else { Activity::Unknown };
        }
        Ok(())
    }

    fn begin_connection(&self) -> Result<(), String> {
        let mut phase = self.0.lock().map_err(|_| "Device activity state unavailable")?;
        let previous = match *phase {
            Activity::Idle => PreviousActivity::Idle,
            Activity::Unknown => PreviousActivity::Unknown,
            Activity::Connected => PreviousActivity::Connected,
            Activity::Uninitialized | Activity::Connecting { .. } | Activity::Updating =>
                return Err("A connection or update is already in progress.".into()),
        };
        *phase = Activity::Connecting { previous };
        Ok(())
    }

    fn finish_connection(&self, connected: bool) -> Result<(), String> {
        let mut phase = self.0.lock().map_err(|_| "Device activity state unavailable")?;
        let Activity::Connecting { previous } = *phase else {
            return Err("Connection state changed unexpectedly.".into());
        };
        *phase = if connected { Activity::Connected } else {
            match previous {
                PreviousActivity::Idle => Activity::Idle,
                PreviousActivity::Unknown => Activity::Unknown,
                PreviousActivity::Connected => Activity::Connected,
            }
        };
        Ok(())
    }

    fn end_session(&self, confirmed_safe: bool) -> Result<(), String> {
        let mut phase = self.0.lock().map_err(|_| "Device activity state unavailable")?;
        if *phase == Activity::Updating { return Err("An update is in progress.".into()); }
        *phase = if confirmed_safe { Activity::Idle } else { Activity::Unknown };
        Ok(())
    }

    fn begin_update(&self) -> Result<(), String> {
        let mut phase = self.0.lock().map_err(|_| "Device activity state unavailable")?;
        if *phase != Activity::Idle {
            return Err("Disconnect safely from the board and confirm the previous session stopped before updating.".into());
        }
        *phase = Activity::Updating;
        Ok(())
    }

    pub(crate) fn with_connected<T>(&self, action: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
        let phase = self.0.lock().map_err(|_| "Device activity state unavailable")?;
        if *phase != Activity::Connected {
            return Err("A verified board connection is required to start the PA receiver.".into());
        }
        action()
    }

    fn cancel_update(&self) -> Result<(), String> {
        let mut phase = self.0.lock().map_err(|_| "Device activity state unavailable")?;
        if *phase != Activity::Updating { return Err("Update state changed unexpectedly.".into()); }
        *phase = Activity::Idle;
        Ok(())
    }
}

#[tauri::command]
pub fn desktop_initialize_activity(gate: tauri::State<'_, ActivityGate>, confirmed_safe: bool) -> Result<(), String> {
    gate.initialize(confirmed_safe)
}

#[tauri::command]
pub fn desktop_begin_board_connection(gate: tauri::State<'_, ActivityGate>) -> Result<(), String> {
    gate.begin_connection()
}

#[tauri::command]
pub fn desktop_finish_board_connection(gate: tauri::State<'_, ActivityGate>, connected: bool) -> Result<(), String> {
    gate.finish_connection(connected)
}

#[tauri::command]
pub fn desktop_end_board_session(gate: tauri::State<'_, ActivityGate>, confirmed_safe: bool) -> Result<(), String> {
    gate.end_session(confirmed_safe)
}

fn ensure_receiver_idle(status: &crate::pa_stream::PaReceiverStatus) -> Result<(), String> {
    if status.running || status.connected || status.stop_requested {
        Err("Stop the PA receiver before installing an update.".into())
    } else {
        Ok(())
    }
}

fn supported_bundle(bundle: Option<tauri::utils::config::BundleType>, os: &str) -> bool {
    use tauri::utils::config::BundleType;
    matches!((os, bundle),
        ("linux", Some(BundleType::AppImage)) |
        ("macos", Some(BundleType::App)) |
        ("windows", Some(BundleType::Msi | BundleType::Nsis)))
}

#[tauri::command]
pub fn desktop_current_version(app: tauri::AppHandle) -> String {
    app.package_info().version.to_string()
}

fn trusted_update_url(url: &str) -> bool {
    url.starts_with("https://github.com/ZQ200630/kria-updates/releases/download/")
}

#[tauri::command]
pub async fn desktop_check_update(app: tauri::AppHandle, state: tauri::State<'_, UpdateState>) -> Result<Option<UpdatePreview>, String> {
    *state.pending.lock().map_err(|_| "Update state unavailable")? = None;
    let updater = app.updater().map_err(|err| format!("Update service is unavailable: {err}"))?;
    let Some(update) = updater.check().await.map_err(|err| format!("Update check failed: {err}"))? else {
        return Ok(None);
    };
    if !trusted_update_url(update.download_url.as_str()) {
        return Err("Update URL is not from the trusted release repository".into());
    }
    let id = state.serial.fetch_add(1, Ordering::Relaxed) + 1;
    let preview = UpdatePreview { id, version: update.version.clone(), notes: update.body.clone(), source: "online", verified: false };
    *state.pending.lock().map_err(|_| "Update state unavailable")? = Some((id, Candidate::Online(update)));
    Ok(Some(preview))
}

#[tauri::command]
pub fn desktop_inspect_update_file(app: tauri::AppHandle, state: tauri::State<'_, UpdateState>) -> Result<Option<UpdatePreview>, String> {
    *state.pending.lock().map_err(|_| "Update state unavailable")? = None;
    let Some(path) = rfd::FileDialog::new().add_filter("Kria desktop update", &["kria-update"]).pick_file() else {
        return Ok(None);
    };
    let file = std::fs::File::open(&path).map_err(|err| format!("Cannot open update file: {err}"))?;
    let mut bytes = Vec::new();
    file.take(MAX_PACKAGE + MAX_METADATA + 1024 * 1024 + 1)
        .read_to_end(&mut bytes).map_err(|err| format!("Cannot read update file: {err}"))?;
    let (metadata, payload) = parse_offline_update(&bytes)?;
    let updater = app.updater().map_err(|err| format!("Update service is unavailable: {err}"))?;
    let update = updater.restore_update(metadata).map_err(|err| format!("Invalid update metadata: {err}"))?
        .ok_or("This update is not newer than the installed version")?;
    if !trusted_update_url(update.download_url.as_str()) {
        return Err("Update URL is not from the trusted release repository".into());
    }
    update.verify(&payload).map_err(|err| format!("Update signature verification failed: {err}"))?;
    let id = state.serial.fetch_add(1, Ordering::Relaxed) + 1;
    let preview = UpdatePreview { id, version: update.version.clone(), notes: update.body.clone(), source: "file", verified: true };
    *state.pending.lock().map_err(|_| "Update state unavailable")? = Some((id, Candidate::Offline(update, payload)));
    Ok(Some(preview))
}

#[tauri::command]
pub async fn desktop_install_update(
    id: u64, board_connected: bool, capture_may_be_running: bool,
    state: tauri::State<'_, UpdateState>, receiver: tauri::State<'_, crate::pa_stream::PaTcpReceiver>,
    gate: tauri::State<'_, ActivityGate>,
) -> Result<(), String> {
    if board_connected || capture_may_be_running {
        return Err("Stop acquisition and disconnect from the board before installing an update.".into());
    }
    if !supported_bundle(tauri::utils::platform::bundle_type(), std::env::consts::OS) {
        return Err("This installation format cannot be updated in place. Install a supported Kria Remote Control package first.".into());
    }
    ensure_receiver_idle(&receiver.status())?;
    gate.begin_update()?;
    let candidate = {
        let mut pending = match state.pending.lock() {
            Ok(pending) => pending,
            Err(_) => { gate.cancel_update()?; return Err("Update state unavailable".into()); }
        };
        if pending.as_ref().map(|entry| entry.0) != Some(id) {
            gate.cancel_update()?;
            return Err("The selected update is no longer available. Check again.".into());
        }
        pending.take().expect("candidate was checked").1
    };
    let result = match candidate {
        Candidate::Online(update) => update.download_and_install(|_, _| {}, || {}).await
            .map_err(|err| format!("Update installation failed: {err}")),
        Candidate::Offline(update, payload) => tauri::async_runtime::spawn_blocking(move || update.install(payload))
            .await.map_err(|err| format!("Update task failed: {err}"))
            .and_then(|result| result.map_err(|err| format!("Update installation failed: {err}"))),
    };
    if result.is_err() { gate.cancel_update()?; }
    result
}

fn parse_offline_update(bytes: &[u8]) -> Result<(serde_json::Value, Vec<u8>), String> {
    if bytes.len() as u64 > MAX_PACKAGE + MAX_METADATA + 1024 * 1024 {
        return Err("Update file is too large".into());
    }
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| "Invalid update file")?;
    if archive.len() != 2 {
        return Err("Unexpected update package contents".into());
    }
    let mut metadata = None;
    let mut payload = None;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|_| "Invalid update entry")?;
        if entry.is_dir() || entry.unix_mode().is_some_and(|mode| mode & 0o170000 == 0o120000) {
            return Err("Invalid update entry".into());
        }
        match entry.name() {
            "release.json" if metadata.is_none() && entry.size() <= MAX_METADATA => {
                let mut data = Vec::new();
                entry.read_to_end(&mut data).map_err(|_| "Cannot read update metadata")?;
                metadata = Some(serde_json::from_slice(&data).map_err(|_| "Invalid update metadata")?);
            }
            "update.bin" if payload.is_none() && entry.size() > 0 && entry.size() <= MAX_PACKAGE => {
                let mut data = Vec::new();
                entry.read_to_end(&mut data).map_err(|_| "Cannot read update payload")?;
                payload = Some(data);
            }
            _ => return Err("Unexpected update package contents".into()),
        }
    }
    Ok((metadata.ok_or("Missing release metadata")?, payload.ok_or("Missing update payload")?))
}

#[cfg(test)]
mod tests {
    use super::{parse_offline_update, trusted_update_url, ensure_receiver_idle, supported_bundle, ActivityGate};
    use tauri::utils::config::BundleType;
    use std::io::{Cursor, Write};
    use zip::write::SimpleFileOptions;

    fn package(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, body) in files {
            writer.start_file(*name, SimpleFileOptions::default()).expect("file");
            writer.write_all(body).expect("write");
        }
        writer.finish().expect("finish").into_inner()
    }

    #[test]
    fn reads_single_platform_package_and_metadata() {
        let zip = package(&[("release.json", br#"{"version":"1.1.0"}"#), ("update.bin", b"bytes")]);
        let (metadata, payload) = parse_offline_update(&zip).expect("valid archive");
        assert_eq!(metadata["version"], "1.1.0");
        assert_eq!(payload, b"bytes");
    }

    #[test]
    fn rejects_unexpected_or_duplicate_archive_entries() {
        let zip = package(&[("release.json", b"{}"), ("update.bin", b"x"), ("../bad", b"x")]);
        assert!(parse_offline_update(&zip).is_err());
        let mut duplicate = package(&[("update.bin", b"x"), ("update.bix", b"y")]);
        for offset in (0..duplicate.len().saturating_sub(10)).rev() {
            if &duplicate[offset..offset + 10] == b"update.bix" {
                duplicate[offset + 9] = b'n';
            }
        }
        assert!(parse_offline_update(&duplicate).is_err());
    }

    #[test]
    fn only_accepts_the_project_release_origin() {
        assert!(trusted_update_url("https://github.com/ZQ200630/kria-updates/releases/download/v1/app.bin"));
        assert!(!trusted_update_url("http://github.com/ZQ200630/kria-updates/releases/download/v1/app.bin"));
        assert!(!trusted_update_url("https://evil.example/ZQ200630/kria-updates/releases/download/v1/app.bin"));
        assert!(!trusted_update_url("https://github.com/other/repo/releases/download/v1/app.bin"));
    }

    #[test]
    fn refuses_install_while_local_pa_receiver_is_active() {
        let receiver = crate::pa_stream::PaTcpReceiver::new();
        let mut status = receiver.status();
        assert!(ensure_receiver_idle(&status).is_ok());
        status.running = true;
        assert!(ensure_receiver_idle(&status).is_err());
        status.running = false;
        status.connected = true;
        assert!(ensure_receiver_idle(&status).is_err());
    }

    #[test]
    fn refuses_to_replace_a_raw_executable_or_unqualified_linux_package() {
        assert!(!supported_bundle(None, "linux"));
        assert!(!supported_bundle(Some(BundleType::Deb), "linux"));
        assert!(supported_bundle(Some(BundleType::AppImage), "linux"));
    }

    #[test]
    fn blocks_connect_and_install_races_and_unknown_disconnects() {
        let gate = ActivityGate::default();
        assert!(gate.begin_update().is_err());
        gate.initialize(true).unwrap();
        gate.begin_connection().unwrap();
        assert!(gate.begin_update().is_err());
        gate.finish_connection(true).unwrap();
        assert!(gate.begin_update().is_err());
        gate.end_session(false).unwrap();
        assert!(gate.begin_update().is_err());
        gate.begin_connection().unwrap();
        gate.finish_connection(true).unwrap();
        gate.end_session(true).unwrap();
        gate.begin_update().unwrap();
        assert!(gate.begin_connection().is_err());
        gate.cancel_update().unwrap();
        gate.begin_connection().unwrap();
        gate.finish_connection(false).unwrap();
    }

    #[test]
    fn only_one_of_concurrent_connect_and_update_can_begin() {
        let gate = std::sync::Arc::new(ActivityGate::default());
        gate.initialize(true).unwrap();
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(3));
        let connect_gate = gate.clone();
        let connect_barrier = barrier.clone();
        let connect = std::thread::spawn(move || {
            connect_barrier.wait();
            connect_gate.begin_connection().is_ok()
        });
        let update_gate = gate.clone();
        let update_barrier = barrier.clone();
        let update = std::thread::spawn(move || {
            update_barrier.wait();
            update_gate.begin_update().is_ok()
        });
        barrier.wait();
        assert_ne!(connect.join().unwrap(), update.join().unwrap());
    }

    #[test]
    fn receiver_can_start_only_during_a_connected_session() {
        let gate = ActivityGate::default();
        gate.initialize(true).unwrap();
        assert!(gate.with_connected(|| Ok(())).is_err());
        gate.begin_connection().unwrap();
        gate.finish_connection(true).unwrap();
        assert!(gate.with_connected(|| Ok(())).is_ok());
        gate.end_session(true).unwrap();
        gate.begin_update().unwrap();
        assert!(gate.with_connected(|| Ok(())).is_err());
    }

    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    #[test]
    fn baseline_1_0_rejects_replay_and_recognizes_newer_signed_metadata() {
        use tauri_plugin_updater::UpdaterExt;
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.package_info_mut().version = "1.0.0".parse().expect("baseline version");
        context.config_mut().plugins.0.insert("updater".into(), serde_json::json!({
            "pubkey": include_str!("../tests/fixtures/baseline-1.0.1-test.pub").trim(),
            "requireSignedVersion": true,
            "endpoints": ["https://github.com/ZQ200630/kria-updates/releases/download/desktop-stable/latest.json"]
        }));
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context).expect("mock app");
        let updater = app.updater().expect("updater");
        let mut release = serde_json::json!({
            "version":"1.0.0", "platforms": {"linux-x86_64": {
                "url":"https://github.com/ZQ200630/kria-updates/releases/download/v1/test.bin",
                "signature":include_str!("../tests/fixtures/baseline-1.0.1-test.sig").trim()
            }}
        });
        assert!(updater.restore_update(release.clone()).expect("same version").is_none());
        release["version"] = "0.9.9".into();
        assert!(updater.restore_update(release.clone()).expect("older version").is_none());
        release["version"] = "1.0.1".into();
        let newer = updater.restore_update(release.clone()).expect("newer metadata").expect("update");
        let payload = include_bytes!("../tests/fixtures/update-test.bin");
        assert!(newer.verify(payload).is_ok());
        assert!(newer.verify(b"tampered").is_err());

        // The official installer replaces only this disposable synthetic file.
        let unique = format!("kria-baseline-update-{}-{}", std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos());
        let directory = std::env::temp_dir().join(unique);
        std::fs::create_dir(&directory).expect("isolated directory");
        let installed = directory.join("test.AppImage");
        std::fs::write(&installed, b"1.0.0 installed baseline").expect("baseline");
        let sandbox = app.updater_builder().executable_path(&installed).build().expect("sandbox updater");
        let signed = sandbox.restore_update(release).expect("valid metadata").expect("new version");
        assert!(signed.install(b"tampered").is_err());
        assert_eq!(std::fs::read(&installed).unwrap(), b"1.0.0 installed baseline");
        signed.install(payload).expect("install 1.0.1 signed fixture");
        assert_eq!(std::fs::read(&installed).unwrap(), payload);
        std::fs::remove_dir_all(directory).expect("clean sandbox");
    }

    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    #[test]
    fn official_updater_verifies_offline_signature_and_version_binding() {
        use tauri_plugin_updater::UpdaterExt;
        let public = include_str!("../tests/fixtures/update-test.pub").trim();
        let signature = include_str!("../tests/fixtures/update-test.bin.sig").trim();
        let payload = include_bytes!("../tests/fixtures/update-test.bin");
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.config_mut().plugins.0.insert("updater".into(), serde_json::json!({
            "pubkey": public, "requireSignedVersion": true,
            "endpoints": ["https://github.com/ZQ200630/kria-updates/releases/download/desktop-stable/latest.json"]
        }));
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context).expect("mock app");
        let updater = app.updater().expect("updater");
        let mut release = serde_json::json!({
            "version":"1.0.0", "platforms": {"linux-x86_64": {
                "url":"https://github.com/ZQ200630/kria-updates/releases/download/v1/test.bin",
                "signature":signature
            }}
        });
        let update = updater.restore_update(release.clone()).expect("restore").expect("newer");
        assert!(update.verify(payload).is_ok());
        assert!(update.verify(b"changed").is_err());
        release["version"] = "1.1.0".into();
        let wrong_version = updater.restore_update(release).expect("restore").expect("newer");
        assert!(wrong_version.verify(payload).is_err());

        // Exercise the official Linux installer on a disposable synthetic file,
        // never on the running executable or a user's installation.
        let unique = format!("kria-updater-test-{}-{}", std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos());
        let directory = std::env::temp_dir().join(unique);
        std::fs::create_dir(&directory).expect("isolated directory");
        let installed = directory.join("test.AppImage");
        std::fs::write(&installed, b"old candidate").expect("old candidate");
        let sandbox_updater = app.updater_builder().executable_path(&installed).build().expect("sandbox updater");
        let signed = sandbox_updater.restore_update(serde_json::json!({
            "version":"1.0.0", "platforms": {"linux-x86_64": {
                "url":"https://github.com/ZQ200630/kria-updates/releases/download/v1/test.bin",
                "signature":signature
            }}
        })).expect("restore").expect("newer");
        assert!(signed.install(b"changed").is_err());
        assert_eq!(std::fs::read(&installed).unwrap(), b"old candidate");
        signed.install(payload).expect("install signed fixture");
        assert_eq!(std::fs::read(&installed).unwrap(), payload);
        std::fs::remove_dir_all(directory).expect("clean sandbox");
    }

    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    #[test]
    #[ignore = "requires a local test HTTPS server supplied by the integration harness"]
    fn official_updater_checks_and_downloads_from_test_server() {
        use tauri_plugin_updater::UpdaterExt;
        let endpoint = std::env::var("KRIA_TEST_UPDATE_ENDPOINT").expect("test endpoint");
        assert!(endpoint.starts_with("https://127.0.0.1:"));
        let public = include_str!("../tests/fixtures/update-test.pub").trim();
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.config_mut().plugins.0.insert("updater".into(), serde_json::json!({
            "pubkey": public, "requireSignedVersion": true,
            "endpoints": [endpoint],
            "dangerousAcceptInvalidCerts": true
        }));
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context).expect("mock app");
        let updater = app.updater_builder().no_proxy().build().expect("test updater");
        tauri::async_runtime::block_on(async {
            let update = updater.check().await.expect("online check").expect("newer");
            assert_eq!(update.version, "1.0.0");
            let bytes = update.download(|_, _| {}, || {}).await.expect("signed download");
            assert_eq!(bytes, include_bytes!("../tests/fixtures/update-test.bin"));
        });
    }

    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    #[test]
    #[ignore = "requires a separately built, signed release package"]
    fn production_signed_offline_release_upgrades_disposable_appimage() {
        use tauri_plugin_updater::UpdaterExt;
        let path = std::path::PathBuf::from(std::env::var("KRIA_TEST_SIGNED_RELEASE").expect("signed offline package"));
        let bytes = std::fs::read(&path).expect("offline package");
        let (metadata, payload) = parse_offline_update(&bytes).expect("parse offline package");
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.package_info_mut().version = "1.0.0".parse().unwrap();
        context.config_mut().plugins.0.insert("updater".into(), conf["plugins"]["updater"].clone());
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context).unwrap();
        let unique = format!("kria-production-update-{}-{}", std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos());
        let directory = std::env::temp_dir().join(unique);
        std::fs::create_dir(&directory).unwrap();
        let installed = directory.join("test.AppImage");
        std::fs::write(&installed, b"disposable 1.0.0 baseline").unwrap();
        let updater = app.updater_builder().executable_path(&installed).build().unwrap();
        let platforms = metadata["platforms"].as_object().expect("platforms");
        assert_eq!(platforms.len(), 4);
        for details in platforms.values() {
            let mut one_platform = metadata.clone();
            one_platform["platforms"] = serde_json::json!({"linux-x86_64": details});
            let candidate = updater.restore_update(one_platform).unwrap().expect("newer release");
            let filename = details["url"].as_str().unwrap().rsplit('/').next().unwrap();
            let artifact = std::fs::read(path.parent().unwrap().join(filename)).expect("platform artifact");
            candidate.verify(&artifact).expect("platform signature");
        }
        let update = updater.restore_update(metadata).unwrap().expect("newer release");
        assert_eq!(update.version, std::env::var("KRIA_TEST_EXPECTED_VERSION").unwrap_or_else(|_| "1.0.2".into()));
        update.verify(&payload).expect("production signature");
        assert!(update.verify(b"tampered").is_err());
        update.install(&payload).expect("install disposable update");
        assert_eq!(std::fs::read(installed).unwrap(), payload);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    #[test]
    #[ignore = "requires access to the published update feed"]
    fn production_online_feed_downloads_signed_update() {
        use tauri_plugin_updater::UpdaterExt;
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.package_info_mut().version = "1.0.0".parse().unwrap();
        context.config_mut().plugins.0.insert("updater".into(), conf["plugins"]["updater"].clone());
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context).unwrap();
        let updater = app.updater().unwrap();
        tauri::async_runtime::block_on(async {
            let update = updater.check().await.expect("check published feed").expect("newer release");
            assert_eq!(update.version, std::env::var("KRIA_TEST_EXPECTED_VERSION").unwrap_or_else(|_| "1.0.2".into()));
            assert!(trusted_update_url(update.download_url.as_str()));
            let bytes = update.download(|_, _| {}, || {}).await.expect("download and verify signature");
            assert!(bytes.starts_with(b"\x7fELF"));
        });
    }
}
