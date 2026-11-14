//! `bmimg://` protocol: serves covers and portraits from the local cache and
//! fetches them once from the source when missing. Requests that cannot be
//! served (offline, 404) return 404 so the UI can show its placeholder.
//!
//! Routes:
//!   bmimg://localhost/cover/<cover_id>-<S|M|L>       Open Library cover by id
//!   bmimg://localhost/olauthor/<photo_id>-<S|M|L>    Open Library author photo
//!   bmimg://localhost/remote/<base64url(url)>        Whitelisted remote image (Commons)

use base64::Engine;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, SystemTime};
use tauri::http::{Response, StatusCode};
use tokio::sync::Semaphore;

const ALLOWED_REMOTE_HOSTS: &[&str] = &["upload.wikimedia.org", "thumb.wikimedia.org", "commons.wikimedia.org", "covers.openlibrary.org"];
const MISSING_RETRY: Duration = Duration::from_secs(7 * 24 * 3600);

#[derive(Clone)]
pub struct ImageCache {
    pub covers_dir: PathBuf,
    pub authors_dir: PathBuf,
    client: reqwest::Client,
    permits: Arc<Semaphore>,
}

impl ImageCache {
    pub fn new(covers_dir: PathBuf, authors_dir: PathBuf) -> Self {
        let builder = reqwest::Client::builder()
            .user_agent("Bookmarked/1.0 (personal library)")
            .timeout(Duration::from_secs(20));
        // Android: the OS certificate verifier needs JNI setup Tauri doesn't do,
        // so ship Mozilla's root set instead. Desktop/iOS use the system store.
        // tls_certs_only() is the one path in reqwest 0.13 that bypasses the
        // platform verifier (which panics on Android without JNI init).
        #[cfg(target_os = "android")]
        let builder = builder.tls_certs_only(
            webpki_root_certs::TLS_SERVER_ROOT_CERTS.iter().filter_map(|der| reqwest::Certificate::from_der(der.as_ref()).ok()),
        );
        let client = builder.build().expect("http client");
        Self { covers_dir, authors_dir, client, permits: Arc::new(Semaphore::new(6)) }
    }

    /// Map a request path to (local file, remote URL).
    fn resolve(&self, path: &str) -> Option<(PathBuf, String)> {
        let mut parts = path.trim_start_matches('/').splitn(2, '/');
        let kind = parts.next()?;
        let rest = parts.next()?;
        match kind {
            "cover" | "olauthor" => {
                let (id, size) = rest.split_once('-')?;
                if !id.chars().all(|c| c.is_ascii_digit()) || !matches!(size, "S" | "M" | "L") {
                    return None;
                }
                let (dir, seg, prefix) = if kind == "cover" {
                    (&self.covers_dir, "b", "")
                } else {
                    (&self.authors_dir, "a", "ol-")
                };
                Some((
                    dir.join(format!("{prefix}{id}-{size}.jpg")),
                    format!("https://covers.openlibrary.org/{seg}/id/{id}-{size}.jpg?default=false"),
                ))
            }
            "remote" => {
                let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(rest).ok()?;
                let url = String::from_utf8(bytes).ok()?;
                let host = url.strip_prefix("https://")?.split('/').next()?;
                if !ALLOWED_REMOTE_HOSTS.contains(&host) {
                    return None;
                }
                Some((self.authors_dir.join(format!("{:016x}.img", fnv1a(url.as_bytes()))), url))
            }
            _ => None,
        }
    }

    pub async fn serve(&self, path: &str) -> Response<Vec<u8>> {
        let Some((file, url)) = self.resolve(path) else { return status(StatusCode::BAD_REQUEST) };
        if let Ok(bytes) = tokio_read(&file).await {
            return ok(bytes, &file);
        }
        let missing = file.with_extension("missing");
        if let Ok(meta) = std::fs::metadata(&missing) {
            let fresh = meta.modified().ok().and_then(|m| SystemTime::now().duration_since(m).ok());
            if fresh.map(|d| d < MISSING_RETRY).unwrap_or(true) {
                return status(StatusCode::NOT_FOUND);
            }
        }
        let _permit = self.permits.acquire().await;
        match self.client.get(&url).send().await {
            Ok(resp) if resp.status().is_success() => match resp.bytes().await {
                Ok(bytes) if bytes.len() > 200 => {
                    let tmp = file.with_extension("part");
                    if std::fs::write(&tmp, &bytes).is_ok() {
                        let _ = std::fs::rename(&tmp, &file);
                    }
                    ok(bytes.to_vec(), &file)
                }
                _ => status(StatusCode::NOT_FOUND),
            },
            Ok(resp) if resp.status() == reqwest::StatusCode::NOT_FOUND => {
                let _ = std::fs::write(&missing, b"");
                status(StatusCode::NOT_FOUND)
            }
            Ok(resp) => {
                log::warn!("image fetch {url}: HTTP {}", resp.status());
                status(StatusCode::NOT_FOUND)
            }
            Err(e) => {
                log::warn!("image fetch {url} failed: {e}"); // offline or transient: try again next time
                status(StatusCode::NOT_FOUND)
            }
        }
    }
}

async fn tokio_read(path: &PathBuf) -> std::io::Result<Vec<u8>> {
    let p = path.clone();
    tauri::async_runtime::spawn_blocking(move || std::fs::read(p)).await.map_err(std::io::Error::other)?
}

fn ok(bytes: Vec<u8>, file: &PathBuf) -> Response<Vec<u8>> {
    let mime = sniff(&bytes, file);
    Response::builder()
        .status(StatusCode::OK)
        .header("Content-Type", mime)
        .header("Cache-Control", "max-age=31536000, immutable")
        .header("Access-Control-Allow-Origin", "*")
        .body(bytes)
        .unwrap()
}

fn status(code: StatusCode) -> Response<Vec<u8>> {
    Response::builder().status(code).header("Access-Control-Allow-Origin", "*").body(Vec::new()).unwrap()
}

fn sniff(bytes: &[u8], file: &PathBuf) -> &'static str {
    match bytes {
        [0x89, b'P', b'N', b'G', ..] => "image/png",
        [b'G', b'I', b'F', ..] => "image/gif",
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => "image/webp",
        [b'<', ..] => "image/svg+xml",
        _ if file.extension().map(|e| e == "png").unwrap_or(false) => "image/png",
        _ => "image/jpeg",
    }
}

pub fn fnv1a(data: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in data {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_routes_and_rejects_others() {
        let c = ImageCache::new("/c".into(), "/a".into());
        let (f, u) = c.resolve("/cover/12345-M").unwrap();
        assert_eq!(f, PathBuf::from("/c/12345-M.jpg"));
        assert!(u.starts_with("https://covers.openlibrary.org/b/id/12345-M.jpg"));
        assert!(c.resolve("/cover/12a-M").is_none());
        assert!(c.resolve("/cover/12-X").is_none());
        let enc = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode("https://evil.example/x.jpg");
        assert!(c.resolve(&format!("/remote/{enc}")).is_none());
        let enc = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode("https://upload.wikimedia.org/wikipedia/commons/a/ab/X.jpg");
        assert!(c.resolve(&format!("/remote/{enc}")).is_some());
    }
}
