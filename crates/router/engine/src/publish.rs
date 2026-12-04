use humming_router_io::write_ses;
use humming_router_types::{RoutingBoard, RoutingResult};
use serde::Serialize;
use std::error::Error;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static NEXT_DIR: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone)]
pub struct StagedArtifacts {
    pub dir: PathBuf,
}

fn unique_name(prefix: &str) -> String {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let sequence = NEXT_DIR.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}-{}-{timestamp}-{sequence}", std::process::id())
}

fn hash_bytes(parts: &[&[u8]]) -> String {
    let mut hash = 0xcbf29ce484222325_u64;
    for part in parts {
        for byte in *part {
            hash ^= *byte as u64;
            hash = hash.wrapping_mul(0x100000001b3);
        }
    }
    format!("{hash:016x}")
}

fn json_bytes<T: Serialize>(value: &T) -> Result<Vec<u8>, Box<dyn Error>> {
    Ok(serde_json::to_vec_pretty(value)?)
}

pub fn write_staged_result(
    board: &RoutingBoard,
    result: &mut RoutingResult,
    parent: &Path,
) -> Result<StagedArtifacts, Box<dyn Error>> {
    fs::create_dir_all(parent)?;
    let dir = parent.join(unique_name(".humming-stage"));
    fs::create_dir(&dir)?;
    // Removes the half-written staging dir on any early return; disarmed once both files are in place.
    let guard = StagingGuard(Some(dir.clone()));
    let ses = write_ses(board, &result.routes)?;
    let ses_bytes = ses.as_bytes();
    fs::write(dir.join("routed.ses"), ses_bytes)?;
    result.reproducibility.output_hash = Some(hash_bytes(&[ses_bytes]));
    fs::write(dir.join("routing-result.json"), json_bytes(result)?)?;
    guard.disarm();
    Ok(StagedArtifacts { dir })
}

struct StagingGuard(Option<PathBuf>);

impl StagingGuard {
    fn disarm(mut self) {
        self.0 = None;
    }
}

impl Drop for StagingGuard {
    fn drop(&mut self) {
        if let Some(dir) = self.0.take() {
            let _ = fs::remove_dir_all(dir);
        }
    }
}

pub fn publish_staged(staged: &StagedArtifacts, final_dir: &Path) -> Result<(), Box<dyn Error>> {
    if let Some(parent) = final_dir
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
    {
        fs::create_dir_all(parent)?;
    }
    if !final_dir.exists() {
        fs::rename(&staged.dir, final_dir)?;
        return Ok(());
    }

    let backup = final_dir.with_file_name(unique_name(".humming-backup"));
    fs::rename(final_dir, &backup)?;
    if let Err(error) = fs::rename(&staged.dir, final_dir) {
        fs::rename(&backup, final_dir)?;
        return Err(error.into());
    }
    fs::remove_dir_all(&backup)?;
    Ok(())
}
