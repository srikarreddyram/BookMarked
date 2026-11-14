//! SQLite access layer: one writer and one reader connection (WAL), the shared
//! migration runner and JSON <-> SQL value conversion for the generic commands.

use rusqlite::types::{Value as SqlValue, ValueRef};
use rusqlite::{params_from_iter, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::path::Path;

/// Migrations shared with the Python importer and the TS test harness.
/// `PRAGMA user_version` records how many have been applied.
pub const MIGRATIONS: &[(&str, &str)] = &[
    ("0001_init", include_str!("../../db/migrations/0001_init.sql")),
    ("0002_social", include_str!("../../db/migrations/0002_social.sql")),
    ("0003_library_sync", include_str!("../../db/migrations/0003_library_sync.sql")),
];

pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    configure(&conn)?;
    Ok(conn)
}

pub fn configure(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;
         PRAGMA busy_timeout = 5000;
         PRAGMA cache_size = -32000;
         PRAGMA temp_store = MEMORY;
         PRAGMA mmap_size = 268435456;",
    )
}

pub fn schema_version(conn: &Connection) -> rusqlite::Result<i64> {
    conn.query_row("PRAGMA user_version", [], |r| r.get(0))
}

/// Apply all pending migrations, each in its own transaction.
pub fn migrate(conn: &mut Connection) -> rusqlite::Result<i64> {
    let current = schema_version(conn)?;
    for (i, (name, sql)) in MIGRATIONS.iter().enumerate() {
        let version = (i + 1) as i64;
        if version <= current {
            continue;
        }
        log::info!("applying migration {name}");
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.execute_batch(&format!("PRAGMA user_version = {version}"))?;
        tx.commit()?;
    }
    schema_version(conn)
}

pub fn json_to_sql(v: &Value) -> SqlValue {
    match v {
        Value::Null => SqlValue::Null,
        Value::Bool(b) => SqlValue::Integer(*b as i64),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                SqlValue::Integer(i)
            } else {
                SqlValue::Real(n.as_f64().unwrap_or(0.0))
            }
        }
        Value::String(s) => SqlValue::Text(s.clone()),
        other => SqlValue::Text(other.to_string()),
    }
}

fn sql_to_json(v: ValueRef<'_>) -> Value {
    match v {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) => Value::from(i),
        ValueRef::Real(f) => serde_json::Number::from_f64(f).map(Value::Number).unwrap_or(Value::Null),
        ValueRef::Text(t) => Value::String(String::from_utf8_lossy(t).into_owned()),
        ValueRef::Blob(_) => Value::Null,
    }
}

pub fn query(conn: &Connection, sql: &str, params: &[Value]) -> rusqlite::Result<Vec<Map<String, Value>>> {
    let mut stmt = conn.prepare_cached(sql)?;
    let names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let mut rows = stmt.query(params_from_iter(params.iter().map(json_to_sql)))?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let mut obj = Map::with_capacity(names.len());
        for (i, name) in names.iter().enumerate() {
            obj.insert(name.clone(), sql_to_json(row.get_ref(i)?));
        }
        out.push(obj);
    }
    Ok(out)
}

#[derive(Debug, Serialize, Clone, Copy)]
pub struct ExecResult {
    pub changes: usize,
    pub last_insert_id: i64,
}

pub fn execute(conn: &Connection, sql: &str, params: &[Value]) -> rusqlite::Result<ExecResult> {
    let mut stmt = conn.prepare_cached(sql)?;
    let changes = stmt.execute(params_from_iter(params.iter().map(json_to_sql)))?;
    Ok(ExecResult { changes, last_insert_id: conn.last_insert_rowid() })
}

#[derive(Debug, Deserialize)]
pub struct BatchStatement {
    pub sql: String,
    #[serde(default)]
    pub params: Vec<Value>,
}

/// Execute statements atomically. A parameter of the form `{"$ref": n}` is
/// replaced with the `last_insert_id` of statement `n` in the same batch, so a
/// parent row and its children can be inserted in one transaction.
pub fn batch(conn: &mut Connection, statements: &[BatchStatement]) -> Result<Vec<ExecResult>, String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut results: Vec<ExecResult> = Vec::with_capacity(statements.len());
    for (idx, st) in statements.iter().enumerate() {
        let params: Vec<Value> = st
            .params
            .iter()
            .map(|p| match p.get("$ref").and_then(Value::as_u64) {
                Some(r) => results
                    .get(r as usize)
                    .map(|res| Value::from(res.last_insert_id))
                    .ok_or_else(|| format!("statement {idx}: $ref {r} points forward")),
                None => Ok(p.clone()),
            })
            .collect::<Result<_, _>>()?;
        let res = execute(&tx, &st.sql, &params).map_err(|e| format!("statement {idx}: {e}"))?;
        results.push(res);
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn mem() -> Connection {
        let mut c = Connection::open_in_memory().unwrap();
        c.execute_batch("PRAGMA foreign_keys = ON").unwrap();
        migrate(&mut c).unwrap();
        c
    }

    #[test]
    fn migrations_apply_and_are_idempotent() {
        let mut c = mem();
        assert_eq!(schema_version(&c).unwrap(), MIGRATIONS.len() as i64);
        assert_eq!(migrate(&mut c).unwrap(), MIGRATIONS.len() as i64);
        // FTS5 is compiled in
        let n = query(&c, "SELECT count(*) AS n FROM works_fts", &[]).unwrap();
        assert_eq!(n[0]["n"], json!(0));
    }

    #[test]
    fn batch_refs_and_rollback() {
        let mut c = mem();
        let ok = batch(
            &mut c,
            &[
                BatchStatement { sql: "INSERT INTO works(title) VALUES (?)".into(), params: vec![json!("Dune")] },
                BatchStatement {
                    sql: "INSERT INTO personal_books(work_id, reading_status) VALUES (?, 'read')".into(),
                    params: vec![json!({"$ref": 0})],
                },
            ],
        )
        .unwrap();
        assert_eq!(ok.len(), 2);

        // Second statement violates CHECK -> whole batch must roll back.
        let err = batch(
            &mut c,
            &[
                BatchStatement { sql: "INSERT INTO works(title) VALUES ('Emma')".into(), params: vec![] },
                BatchStatement {
                    sql: "INSERT INTO personal_books(work_id, reading_status) VALUES (?, 'bogus')".into(),
                    params: vec![json!({"$ref": 0})],
                },
            ],
        );
        assert!(err.is_err());
        let n = query(&c, "SELECT count(*) AS n FROM works", &[]).unwrap();
        assert_eq!(n[0]["n"], json!(1));
    }

    #[test]
    fn personal_rows_block_catalogue_delete() {
        let mut c = mem();
        batch(
            &mut c,
            &[
                BatchStatement { sql: "INSERT INTO works(title) VALUES ('Dune')".into(), params: vec![] },
                BatchStatement {
                    sql: "INSERT INTO personal_books(work_id) VALUES (?)".into(),
                    params: vec![json!({"$ref": 0})],
                },
            ],
        )
        .unwrap();
        assert!(execute(&c, "DELETE FROM works", &[]).is_err());
    }

    #[test]
    fn half_star_ratings_only() {
        let mut c = mem();
        batch(
            &mut c,
            &[
                BatchStatement { sql: "INSERT INTO works(title) VALUES ('Dune')".into(), params: vec![] },
                BatchStatement { sql: "INSERT INTO personal_books(work_id) VALUES (?)".into(), params: vec![json!({"$ref": 0})] },
            ],
        )
        .unwrap();
        assert!(execute(&c, "INSERT INTO personal_ratings(personal_book_id, rating) VALUES (1, 4.5)", &[]).is_ok());
        assert!(execute(&c, "UPDATE personal_ratings SET rating = 4.3", &[]).is_err());
        assert!(execute(&c, "UPDATE personal_ratings SET rating = 0", &[]).is_err());
    }
}
