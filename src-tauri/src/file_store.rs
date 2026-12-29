use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const BUFFER_SIZE: usize = 1 << 20;

pub fn replace_file(path: &str, write: impl FnOnce(&mut BufWriter<&mut File>) -> Result<(), String>) -> Result<(), String> {
    let target = fs::canonicalize(path).unwrap_or_else(|_| PathBuf::from(path));
    let dir = target.parent().filter(|dir| !dir.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let write_error = |e: std::io::Error| format!("Failed to write {}: {}", path, e);

    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(write_error)?;
    {
        let mut writer = BufWriter::with_capacity(BUFFER_SIZE, temp.as_file_mut());
        write(&mut writer)?;
        writer.flush().map_err(write_error)?;
    }
    temp.as_file().sync_all().map_err(write_error)?;
    if let Ok(metadata) = fs::metadata(&target) {
        temp.as_file().set_permissions(metadata.permissions()).map_err(write_error)?;
    }
    temp.persist(&target).map(|_| ()).map_err(|e| format!("Failed to replace {}: {}", path, e.error))
}

fn backup_time(backup_name: &str, file_name: &str) -> Option<u128> {
    backup_name.strip_prefix(file_name)?.strip_prefix('.')?.strip_suffix(".bak")?.parse().ok()
}

fn prune_backups(source: &Path, file_name: &str, keep: usize) {
    let Some(entries) = source.parent().and_then(|dir| fs::read_dir(dir).ok()) else { return };
    let mut backups: Vec<(u128, PathBuf)> = entries
        .flatten()
        .filter_map(|entry| Some((backup_time(entry.file_name().to_str()?, file_name)?, entry.path())))
        .collect();
    backups.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, path) in backups.into_iter().skip(keep) {
        let _ = fs::remove_file(path);
    }
}

pub fn backup(path: &str, keep: usize) -> Result<(), String> {
    let source = Path::new(path);
    if !source.exists() {
        return Ok(());
    }
    let file_name = source.file_name().and_then(|name| name.to_str()).ok_or_else(|| format!("Invalid path: {}", path))?;
    let millis = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis());
    let dest = source.with_file_name(format!("{}.{}.bak", file_name, millis));

    if let Err(e) = fs::copy(source, &dest) {
        let _ = fs::remove_file(&dest);
        return Err(format!("Failed to back up {}: {}", path, e));
    }
    if keep > 0 {
        prune_backups(source, file_name, keep);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<_> =
            fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().to_string()).collect();
        names.sort();
        names
    }

    #[test]
    fn a_failed_write_keeps_the_original_and_leaves_no_leftovers() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Tibia.dat").to_string_lossy().to_string();
        fs::write(&path, b"original").unwrap();

        let failed = replace_file(&path, |file| {
            file.write_all(b"half").unwrap();
            Err("disk full".into())
        });
        assert!(failed.is_err());
        assert_eq!((fs::read(&path).unwrap(), names(dir.path()).len()), (b"original".to_vec(), 1));

        replace_file(&path, |file| file.write_all(b"new").map_err(|e| e.to_string())).unwrap();
        assert_eq!((fs::read(&path).unwrap(), names(dir.path()).len()), (b"new".to_vec(), 1));
    }

    #[test]
    fn only_the_oldest_generated_backups_of_the_same_file_are_removed() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Tibia.dat").to_string_lossy().to_string();
        for name in ["Tibia.dat", "Tibia.dat.100.bak", "Tibia.dat.200.bak", "Tibia.dat.mine.bak", "Tibia.spr.50.bak"] {
            fs::write(dir.path().join(name), b"x").unwrap();
        }

        backup(&path, 2).unwrap();
        let left = names(dir.path());
        assert_eq!(left.len(), 5);
        assert!(!left.contains(&"Tibia.dat.100.bak".to_string()));
        assert!(["Tibia.dat.200.bak", "Tibia.dat.mine.bak", "Tibia.spr.50.bak"].iter().all(|n| left.contains(&n.to_string())));

        backup(&path, 0).unwrap();
        assert!(names(dir.path()).len() >= 5);
    }
}
