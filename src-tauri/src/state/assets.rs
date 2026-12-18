use super::persistence::{atomic_write_bytes, get_app_data_dir};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use tracing::info;

static ASSET_IO_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AssetReference {
    pub asset_hash: String,
    pub local_file_path: String,
}

pub fn get_assets_dir() -> PathBuf {
    get_app_data_dir().join("images")
}

fn extension_from_mime(mime_type: &str) -> &'static str {
    match mime_type.to_lowercase().as_str() {
        "image/jpeg" | "image/jpg" => "jpg",
        "image/png" => "png",
        "image/webp" => "webp",
        "image/gif" => "gif",
        "image/bmp" => "bmp",
        "image/svg+xml" => "svg",
        _ => "png",
    }
}

/// Imports raw image bytes into the content-addressed asset store.
/// Computes SHA-256 hash and writes the file atomically if not already present.
pub fn import_image_bytes(bytes: &[u8], mime_type: &str) -> Result<AssetReference, String> {
    if bytes.is_empty() {
        return Err("Cannot import empty image buffer".into());
    }

    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let hash_bytes = hasher.finalize();
    let asset_hash = format!("{:x}", hash_bytes);

    let ext = extension_from_mime(mime_type);
    let filename = format!("{}.{}", asset_hash, ext);

    let _guard = ASSET_IO_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let assets_dir = get_assets_dir();
    fs::create_dir_all(&assets_dir)
        .map_err(|e| format!("Failed to create asset directory {:?}: {}", assets_dir, e))?;

    let target_path = assets_dir.join(&filename);
    let local_file_path = target_path.to_string_lossy().to_string();

    if !target_path.exists() {
        atomic_write_bytes(&target_path, bytes)?;
        info!("Saved new image asset to {:?}", target_path);
    } else {
        info!("Reusing existing deduplicated image asset {:?}", target_path);
    }

    Ok(AssetReference {
        asset_hash,
        local_file_path,
    })
}

/// Reads raw asset bytes from the content-addressed asset store by SHA-256 hash.
/// Accepts only 64-character lowercase hex strings to block path traversal.
pub fn read_asset_bytes(asset_hash: &str) -> Result<Vec<u8>, String> {
    if asset_hash.len() != 64 || !asset_hash.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f')) {
        return Err("Invalid asset hash format".into());
    }
    let assets_dir = get_assets_dir();
    if !assets_dir.exists() {
        return Err("Asset directory does not exist".into());
    }
    let prefix = format!("{}.", asset_hash);
    let entries = fs::read_dir(&assets_dir).map_err(|e| format!("Failed to read asset dir: {}", e))?;
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with(&prefix) || name == asset_hash {
            return fs::read(entry.path()).map_err(|e| format!("Failed to read asset file {:?}: {}", entry.path(), e));
        }
    }
    Err(format!("Asset with hash {} not found", asset_hash))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_asset_dedup_by_hash() {
        let sample_bytes = b"DESKTOP_CANVAS_TEST_IMAGE_BYTES_12345";
        let mime = "image/png";

        let ref1 = import_image_bytes(sample_bytes, mime).expect("First import failed");
        let ref2 = import_image_bytes(sample_bytes, mime).expect("Second import failed");

        assert_eq!(ref1.asset_hash, ref2.asset_hash);
        assert_eq!(ref1.local_file_path, ref2.local_file_path);
        assert!(std::path::Path::new(&ref1.local_file_path).exists());
        let read_back = read_asset_bytes(&ref1.asset_hash).expect("read_asset_bytes failed on valid hash");
        assert_eq!(read_back, sample_bytes);
    }

    #[test]
    fn test_read_asset_bytes_rejects_invalid_hash() {
        // Path traversal attempts
        assert!(read_asset_bytes("../../../windows/cmd.exe").is_err());
        assert!(read_asset_bytes("..\\..\\windows\\system32").is_err());
        assert!(read_asset_bytes("/etc/passwd").is_err());

        // Invalid hex characters (uppercase or non-hex)
        assert!(read_asset_bytes(&"g".repeat(64)).is_err());
        assert!(read_asset_bytes(&"z".repeat(64)).is_err());
        assert!(read_asset_bytes(&"A".repeat(64)).is_err());
        assert!(read_asset_bytes(&format!("{}!", "a".repeat(63))).is_err());

        // Incorrect lengths
        assert!(read_asset_bytes("").is_err());
        assert!(read_asset_bytes("abcd").is_err());
        assert!(read_asset_bytes(&"a".repeat(63)).is_err());
        assert!(read_asset_bytes(&"a".repeat(65)).is_err());

        // Non-existent asset with valid 64-char hex format
        assert!(read_asset_bytes(&"0".repeat(64)).is_err());
    }
}
