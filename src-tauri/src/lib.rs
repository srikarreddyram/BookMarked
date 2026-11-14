mod backup;
mod db;
mod images;

use rusqlite::Connection;
use serde::Serialize;
use serde_json::{Map, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{Manager, State};

struct Paths {
    root: PathBuf,
    db: PathBuf,
    backups: PathBuf,
    covers: PathBuf,
    authors: PathBuf,
}

struct AppState {
    writer: Arc<Mutex<Connection>>,
    reader: Arc<Mutex<Connection>>,
    paths: Paths,
    started: Instant,
}

type CmdResult<T> = Result<T, String>;

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> CmdResult<T> + Send + 'static) -> CmdResult<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(err)?
}

/// Read-only query on the reader connection. Rows come back as JSON objects.
#[tauri::command]
async fn db_query(state: State<'_, AppState>, sql: String, params: Option<Vec<Value>>) -> CmdResult<Vec<Map<String, Value>>> {
    let conn = state.reader.clone();
    blocking(move || {
        let c = conn.lock().map_err(err)?;
        db::query(&c, &sql, &params.unwrap_or_default()).map_err(err)
    })
    .await
}

#[tauri::command]
async fn db_execute(state: State<'_, AppState>, sql: String, params: Option<Vec<Value>>) -> CmdResult<db::ExecResult> {
    let conn = state.writer.clone();
    blocking(move || {
        let c = conn.lock().map_err(err)?;
        db::execute(&c, &sql, &params.unwrap_or_default()).map_err(err)
    })
    .await
}

/// Atomic multi-statement write (see db::batch for `$ref` parameters).
#[tauri::command]
async fn db_batch(state: State<'_, AppState>, statements: Vec<db::BatchStatement>) -> CmdResult<Vec<db::ExecResult>> {
    let conn = state.writer.clone();
    blocking(move || {
        let mut c = conn.lock().map_err(err)?;
        db::batch(&mut c, &statements)
    })
    .await
}

#[derive(Serialize)]
struct AppInfo {
    data_dir: String,
    db_path: String,
    db_size_bytes: u64,
    backups_dir: String,
    covers_dir: String,
    cover_cache_bytes: u64,
    schema_version: i64,
    version: String,
}

fn dir_size(p: &PathBuf) -> u64 {
    std::fs::read_dir(p).into_iter().flatten().flatten().filter_map(|e| e.metadata().ok()).map(|m| m.len()).sum()
}

#[tauri::command]
async fn app_info(state: State<'_, AppState>, app: tauri::AppHandle) -> CmdResult<AppInfo> {
    let p = &state.paths;
    let version = db::schema_version(&*state.reader.lock().map_err(err)?).map_err(err)?;
    Ok(AppInfo {
        data_dir: p.root.to_string_lossy().into(),
        db_path: p.db.to_string_lossy().into(),
        db_size_bytes: std::fs::metadata(&p.db).map(|m| m.len()).unwrap_or(0),
        backups_dir: p.backups.to_string_lossy().into(),
        covers_dir: p.covers.to_string_lossy().into(),
        cover_cache_bytes: dir_size(&p.covers) + dir_size(&p.authors),
        schema_version: version,
        version: app.package_info().version.to_string(),
    })
}

/// Called by the UI once the first screen has rendered (benchmark B-P1).
#[tauri::command]
fn report_ready(state: State<'_, AppState>) -> u128 {
    let ms = state.started.elapsed().as_millis();
    log::info!("startup: interactive after {ms} ms");
    ms
}

#[tauri::command]
async fn backup_now(state: State<'_, AppState>, kind: Option<String>) -> CmdResult<String> {
    let conn = state.reader.clone();
    let dir = state.paths.backups.clone();
    let kind = kind.unwrap_or_else(|| "manual".into());
    blocking(move || {
        let dest = backup::new_backup_path(&dir, &kind);
        let t = Instant::now();
        backup::backup_to(&*conn.lock().map_err(err)?, &dest).map_err(err)?;
        log::info!("backup {} written in {} ms", dest.display(), t.elapsed().as_millis());
        if kind == "auto" {
            backup::prune(&dir, "auto", backup::KEEP_AUTO);
        }
        Ok(dest.to_string_lossy().into_owned())
    })
    .await
}

#[tauri::command]
fn list_backups(state: State<'_, AppState>) -> Vec<backup::BackupInfo> {
    backup::list(&state.paths.backups)
}

#[tauri::command]
async fn delete_backup(state: State<'_, AppState>, path: String) -> CmdResult<()> {
    let p = PathBuf::from(&path);
    if p.parent() != Some(state.paths.backups.as_path()) {
        return Err("Only files inside the backups folder can be deleted".into());
    }
    std::fs::remove_file(p).map_err(err)
}

/// Replace the live database with a backup. A safety backup of the current
/// database is always written first.
#[tauri::command]
async fn restore_backup(state: State<'_, AppState>, path: String) -> CmdResult<String> {
    let src = PathBuf::from(&path);
    let max = db::MIGRATIONS.len() as i64;
    backup::validate(&src, max)?;
    let (writer, reader) = (state.writer.clone(), state.reader.clone());
    let db_path = state.paths.db.clone();
    let backups = state.paths.backups.clone();
    blocking(move || {
        let mut w = writer.lock().map_err(err)?;
        let mut r = reader.lock().map_err(err)?;
        let safety = backup::new_backup_path(&backups, "safety");
        backup::backup_to(&r, &safety).map_err(err)?;
        // Copy the backup into the live DB through the backup API (handles WAL safely).
        let source = Connection::open_with_flags(&src, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(err)?;
        {
            let b = rusqlite::backup::Backup::new(&source, &mut w).map_err(err)?;
            b.run_to_completion(256, Duration::from_millis(0), None).map_err(err)?;
        }
        db::configure(&w).map_err(err)?;
        db::migrate(&mut w).map_err(err)?;
        *r = db::open(&db_path).map_err(err)?;
        log::info!("restored database from {} (safety backup {})", src.display(), safety.display());
        Ok(safety.to_string_lossy().into_owned())
    })
    .await
}

#[tauri::command]
async fn write_text_file(path: String, contents: String) -> CmdResult<()> {
    std::fs::write(path, contents).map_err(err)
}

#[tauri::command]
async fn write_binary_file(path: String, base64_data: String) -> CmdResult<()> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(base64_data).map_err(err)?;
    std::fs::write(path, bytes).map_err(err)
}

#[tauri::command]
async fn read_text_file(path: String) -> CmdResult<String> {
    std::fs::read_to_string(path).map_err(err)
}

#[tauri::command]
fn reveal_data_dir(state: State<'_, AppState>) -> CmdResult<()> {
    std::process::Command::new("open").arg(&state.paths.root).spawn().map(|_| ()).map_err(err)
}

/// First launch (or an empty database): unpack the bundled catalogue so the app
/// has every book without running the importer. Never touches a database that
/// holds any works or personal data.
fn seed_catalogue(db_path: &std::path::Path, seed: &std::path::Path) -> Result<bool, Box<dyn std::error::Error>> {
    if !seed.exists() {
        return Ok(false);
    }
    if db_path.exists() {
        let c = Connection::open(db_path)?;
        let has_works: bool = c
            .query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name = 'works') AND EXISTS(SELECT 1 FROM works)", [], |r| r.get(0))
            .unwrap_or(false);
        let has_personal: bool = c.query_row("SELECT EXISTS(SELECT 1 FROM personal_books)", [], |r| r.get(0)).unwrap_or(false);
        if has_works || has_personal {
            return Ok(false);
        }
        drop(c);
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{suffix}", db_path.display()));
        }
    }
    let tmp = db_path.with_extension("seeding");
    let mut input = flate2::read::GzDecoder::new(std::fs::File::open(seed)?);
    let mut out = std::fs::File::create(&tmp)?;
    std::io::copy(&mut input, &mut out)?;
    out.sync_all()?;
    std::fs::rename(&tmp, db_path)?;
    Ok(true)
}

fn init_state(app: &tauri::App, started: Instant) -> Result<AppState, Box<dyn std::error::Error>> {
    let root = app.path().app_data_dir()?;
    let paths = Paths {
        db: root.join("database").join("bookmarked.db"),
        backups: root.join("backups"),
        covers: root.join("covers"),
        authors: root.join("authors"),
        root: root.clone(),
    };
    for d in ["database", "covers", "authors", "backups", "logs", "cache"] {
        std::fs::create_dir_all(root.join(d))?;
    }
    // Desktop ships the seed as a bundle resource file. On iOS/Android resources
    // live inside the app package, so the seed is embedded with the web assets.
    let seed_file = app
        .path()
        .resolve("resources/catalogue.db.gz", tauri::path::BaseDirectory::Resource)
        .ok()
        .filter(|p| p.exists());
    let seeded = match seed_file {
        Some(seed) => seed_catalogue(&paths.db, &seed).map(|s| (s, seed.display().to_string())),
        None => match app.asset_resolver().get("catalogue.db.gz".into()) {
            Some(asset) => {
                let tmp = root.join("cache").join("catalogue.db.gz");
                std::fs::write(&tmp, &asset.bytes)
                    .map_err(|e| e.into())
                    .and_then(|_| seed_catalogue(&paths.db, &tmp))
                    .map(|s| {
                        let _ = std::fs::remove_file(&tmp);
                        (s, "embedded assets".to_string())
                    })
            }
            None => Ok((false, String::new())),
        },
    };
    match seeded {
        Ok((true, from)) => log::info!("catalogue seeded from {from}"),
        Ok(_) => {}
        Err(e) => log::error!("catalogue seed failed: {e}"),
    }
    let mut writer = db::open(&paths.db)?;
    let version = db::migrate(&mut writer)?;
    let reader = db::open(&paths.db)?;
    log::info!("database ready at {} (schema v{version})", paths.db.display());

    // Automatic backup when the last one is older than a day (FR-12.2).
    let has_personal: i64 = reader.query_row("SELECT count(*) FROM personal_books", [], |r| r.get(0)).unwrap_or(0);
    let due = backup::last_auto_age(&paths.backups).map(|a| a > Duration::from_secs(24 * 3600)).unwrap_or(true);
    if has_personal > 0 && due {
        let dest = backup::new_backup_path(&paths.backups, "auto");
        let src = paths.db.clone();
        let backups = paths.backups.clone();
        std::thread::spawn(move || {
            let res = db::open(&src).and_then(|c| backup::backup_to(&c, &dest));
            match res {
                Ok(()) => {
                    backup::prune(&backups, "auto", backup::KEEP_AUTO);
                    log::info!("automatic backup written to {}", dest.display())
                }
                Err(e) => log::error!("automatic backup failed: {e}"),
            }
        });
    }

    Ok(AppState {
        writer: Arc::new(Mutex::new(writer)),
        reader: Arc::new(Mutex::new(reader)),
        paths,
        started,
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let started = Instant::now();
    let builder = tauri::Builder::default();
    #[cfg(mobile)]
    let builder = builder.plugin(tauri_plugin_barcode_scanner::init());
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .max_file_size(2_000_000)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(5))
                .targets([
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir {
                        file_name: Some("bookmarked".into()),
                    }),
                ])
                .build(),
        )
        .setup(move |app| {
            let logs = app.path().app_data_dir()?.join("logs");
            std::fs::create_dir_all(&logs)?;
            let state = init_state(app, started)?;
            let cache = images::ImageCache::new(state.paths.covers.clone(), state.paths.authors.clone());
            app.manage(cache);
            app.manage(state);
            Ok(())
        })
        .register_asynchronous_uri_scheme_protocol("bmimg", |ctx, request, responder| {
            let cache = ctx.app_handle().state::<images::ImageCache>().inner().clone();
            let path = request.uri().path().to_string();
            tauri::async_runtime::spawn(async move {
                responder.respond(cache.serve(&path).await);
            });
        })
        .invoke_handler(tauri::generate_handler![
            db_query,
            db_execute,
            db_batch,
            app_info,
            report_ready,
            backup_now,
            list_backups,
            delete_backup,
            restore_backup,
            write_text_file,
            write_binary_file,
            read_text_file,
            reveal_data_dir
        ])
        .run(tauri::generate_context!())
        .expect("error while running Bookmarked");
}

#[cfg(test)]
mod seed_tests {
    use super::*;
    use std::io::Write;

    fn make_seed(dir: &std::path::Path) -> std::path::PathBuf {
        let src = dir.join("cat.db");
        let mut c = db::open(&src).unwrap();
        db::migrate(&mut c).unwrap();
        c.execute_batch("INSERT INTO works(title) VALUES ('Dune'); PRAGMA journal_mode = DELETE;").unwrap();
        drop(c);
        let gz = dir.join("catalogue.db.gz");
        let mut enc = flate2::write::GzEncoder::new(std::fs::File::create(&gz).unwrap(), flate2::Compression::fast());
        enc.write_all(&std::fs::read(&src).unwrap()).unwrap();
        enc.finish().unwrap();
        gz
    }

    #[test]
    fn seeds_fresh_or_empty_databases_only() {
        let dir = tempfile::tempdir().unwrap();
        let seed = make_seed(dir.path());
        let target = dir.path().join("bookmarked.db");

        assert!(seed_catalogue(&target, &seed).unwrap(), "fresh install is seeded");
        let c = Connection::open(&target).unwrap();
        let n: i64 = c.query_row("SELECT count(*) FROM works", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
        c.execute_batch("INSERT INTO personal_books(work_id) VALUES (1)").unwrap();
        drop(c);

        assert!(!seed_catalogue(&target, &seed).unwrap(), "never overwrites a database with data");
        let c = Connection::open(&target).unwrap();
        let p: i64 = c.query_row("SELECT count(*) FROM personal_books", [], |r| r.get(0)).unwrap();
        assert_eq!(p, 1);
    }
}
