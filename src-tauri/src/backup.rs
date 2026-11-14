//! Backups via the SQLite online backup API (consistent while the app runs)
//! and restore with schema validation plus an automatic safety backup.

use chrono::Local;
use rusqlite::{backup::Backup, Connection, OpenFlags};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const KEEP_AUTO: usize = 10;

#[derive(Serialize)]
pub struct BackupInfo {
    pub path: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub created_at: String,
    pub kind: String,
}

pub fn backup_to(conn: &Connection, dest: &Path) -> rusqlite::Result<()> {
    let mut dst = Connection::open(dest)?;
    {
        let b = Backup::new(conn, &mut dst)?;
        b.run_to_completion(256, Duration::from_millis(5), None)?;
    }
    dst.execute_batch("PRAGMA journal_mode = DELETE;")?;
    Ok(())
}

pub fn new_backup_path(dir: &Path, kind: &str) -> PathBuf {
    dir.join(format!("bookmarked-{}-{}.db", kind, Local::now().format("%Y%m%d-%H%M%S")))
}

pub fn list(dir: &Path) -> Vec<BackupInfo> {
    let mut out: Vec<BackupInfo> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            let name = p.file_name()?.to_string_lossy().to_string();
            if !name.starts_with("bookmarked-") || !name.ends_with(".db") {
                return None;
            }
            let meta = e.metadata().ok()?;
            let created: chrono::DateTime<Local> = meta.modified().ok()?.into();
            let kind = name.trim_start_matches("bookmarked-").split('-').next().unwrap_or("manual").to_string();
            Some(BackupInfo {
                path: p.to_string_lossy().to_string(),
                file_name: name,
                size_bytes: meta.len(),
                created_at: created.to_rfc3339(),
                kind,
            })
        })
        .collect();
    out.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    out
}

pub fn prune(dir: &Path, kind: &str, keep: usize) {
    let mut of_kind: Vec<BackupInfo> = list(dir).into_iter().filter(|b| b.kind == kind).collect();
    if of_kind.len() > keep {
        for b in of_kind.drain(keep..) {
            let _ = std::fs::remove_file(&b.path);
        }
    }
}

/// Returns the last automatic backup's age, if any.
pub fn last_auto_age(dir: &Path) -> Option<Duration> {
    list(dir)
        .into_iter()
        .find(|b| b.kind == "auto")
        .and_then(|b| std::fs::metadata(&b.path).ok()?.modified().ok()?.elapsed().ok())
}

/// A restorable file must be a SQLite DB containing the core tables, with a
/// schema version no newer than this build understands.
pub fn validate(path: &Path, max_version: i64) -> Result<i64, String> {
    let c = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| format!("Not a readable database: {e}"))?;
    let version: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).map_err(|e| e.to_string())?;
    if version < 1 || version > max_version {
        return Err(format!("Unsupported backup schema version {version}"));
    }
    for t in ["works", "personal_books", "custom_lists", "reads"] {
        let n: i64 = c
            .query_row("SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?", [t], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Err(format!("Backup is missing table '{t}'"));
        }
    }
    let ok: String = c.query_row("PRAGMA quick_check", [], |r| r.get(0)).map_err(|e| e.to_string())?;
    if ok != "ok" {
        return Err(format!("Backup failed integrity check: {ok}"));
    }
    Ok(version)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    #[test]
    fn backup_validate_restore_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let live = dir.path().join("live.db");
        let mut c = db::open(&live).unwrap();
        db::migrate(&mut c).unwrap();
        c.execute_batch("INSERT INTO works(title) VALUES ('Middlemarch'); INSERT INTO personal_books(work_id) VALUES (1);")
            .unwrap();
        let dest = new_backup_path(dir.path(), "manual");
        backup_to(&c, &dest).unwrap();
        assert_eq!(validate(&dest, db::MIGRATIONS.len() as i64).unwrap(), db::MIGRATIONS.len() as i64);
        let b = Connection::open(&dest).unwrap();
        let n: i64 = b.query_row("SELECT count(*) FROM personal_books", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
        assert_eq!(list(dir.path()).len(), 1);

        let junk = dir.path().join("bookmarked-junk.db");
        std::fs::write(&junk, b"not a database").unwrap();
        assert!(validate(&junk, 1).is_err());
    }
}
