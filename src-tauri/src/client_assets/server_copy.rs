use std::fs;
use std::io::Write;
use std::path::Path;

use super::Catalog;
use crate::file_store::replace_file;

fn matches_client(client: &[u8], server_path: &str) -> Result<Option<bool>, String> {
    if !Path::new(server_path).is_file() {
        return Ok(None);
    }
    let server = fs::read(server_path).map_err(|e| format!("Failed to read {}: {}", server_path, e))?;
    Ok(Some(server == client))
}

#[tauri::command(async)]
pub fn server_appearances_match(catalog_path: String, server_path: String) -> Result<Option<bool>, String> {
    matches_client(&Catalog::open(&catalog_path)?.read_appearances()?, &server_path)
}

#[tauri::command(async)]
pub fn copy_server_appearances(catalog_path: String, server_path: String) -> Result<(), String> {
    let appearances = Catalog::open(&catalog_path)?.read_appearances()?;
    replace_file(&server_path, |file| {
        file.write_all(&appearances).map_err(|e| format!("Failed to write {}: {}", server_path, e))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_server_copy_follows_the_client_catalog() {
        let root = tempfile::tempdir().unwrap();
        let path = |name: &str| root.path().join(name).to_string_lossy().to_string();
        let catalog = r#"[{"type":"appearances","file":"client.dat"},
            {"type":"sprite","file":"s","spritetype":0,"firstspriteid":0,"lastspriteid":1,"area":0}]"#;
        fs::write(path("catalog-content.json"), catalog).unwrap();
        fs::write(path("client.dat"), b"new").unwrap();
        let state = || server_appearances_match(path("catalog-content.json"), path("appearances.dat")).unwrap();

        assert_eq!(state(), None);
        fs::write(path("appearances.dat"), b"old").unwrap();
        assert_eq!(state(), Some(false));
        copy_server_appearances(path("catalog-content.json"), path("appearances.dat")).unwrap();
        assert_eq!(state(), Some(true));
        assert_eq!(fs::read(path("appearances.dat")).unwrap(), b"new");
    }
}
