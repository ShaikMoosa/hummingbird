use crate::kicad::KicadEngine;
use crate::paths::{kicad_python, script};
use crate::process::{run_path, temp_dir};
use anyhow::{bail, Context, Result};
use humming_router_engine::pipeline::route as route_native;
use humming_router_engine::progress::{RoutingCallbacks, RoutingProgress, RoutingStage};
use humming_router_io::{read_dsn, write_ses};
use humming_router_types::{Reproducibility, RouterConfig, RoutingMetrics, Severity};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeRouteMetrics {
    pub connections: u64,
    pub routed: u64,
    pub unrouted: u64,
    pub routed_percentage: u64,
    pub passes: u32,
    pub ripups: u64,
    pub trace_length: i64,
    pub vias: u64,
    pub bends: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wall_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cpu_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peak_memory_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allocations: Option<u64>,
}

impl NativeRouteMetrics {
    fn from_routing(metrics: &RoutingMetrics, wall_ms: u64) -> Self {
        Self {
            connections: metrics.connections,
            routed: metrics.routed,
            unrouted: metrics.unrouted,
            routed_percentage: metrics.routed_percentage,
            passes: metrics.passes,
            ripups: metrics.ripups,
            trace_length: metrics.trace_length.as_i64(),
            vias: metrics.vias,
            bends: metrics.bends,
            wall_ms: Some(wall_ms),
            cpu_ms: None,
            peak_memory_bytes: None,
            allocations: None,
        }
    }
}

#[derive(Debug, Serialize)]
pub struct RouteResult {
    pub unconnected: usize,
    pub errors: usize,
    #[serde(rename = "routedPath")]
    pub routed_path: PathBuf,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metrics: Option<NativeRouteMetrics>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reproducibility: Option<Reproducibility>,
}

fn ensure_native_success(unrouted: usize, error_violations: usize) -> Result<()> {
    if unrouted != 0 || error_violations != 0 {
        bail!("native routing left {unrouted} unrouted connections and {error_violations} error violations");
    }
    Ok(())
}

fn ensure_drc_success(errors: usize, unconnected: usize) -> Result<()> {
    if errors != 0 || unconnected != 0 {
        bail!("routed board failed DRC with {errors} errors and {unconnected} unconnected nets");
    }
    Ok(())
}

fn hash_bytes(bytes: &[u8]) -> String {
    let mut hash = 0xcbf29ce484222325_u64;
    for byte in bytes {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

fn atomic_copy(source: &Path, destination: &Path) -> Result<()> {
    let parent = destination.parent().unwrap_or_else(|| Path::new("."));
    std::fs::create_dir_all(parent)?;
    let name = destination
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| anyhow::anyhow!("route output has no file name"))?;
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .context("system clock before epoch")?
        .as_nanos();
    let staged = parent.join(format!(".{name}.{}.{nanos}.tmp", std::process::id()));
    if let Err(error) = std::fs::copy(source, &staged) {
        let _ = std::fs::remove_file(&staged);
        return Err(error.into());
    }
    if let Err(error) = std::fs::rename(&staged, destination) {
        let _ = std::fs::remove_file(&staged);
        return Err(error.into());
    }
    Ok(())
}

struct SilentCallbacks;

impl RoutingCallbacks for SilentCallbacks {
    fn on_stage(&mut self, _stage: RoutingStage) {}
    fn on_progress(&mut self, _progress: RoutingProgress) {}
    fn should_cancel(&self) -> bool {
        false
    }
}

pub struct Autorouter {
    kicad: KicadEngine,
}

impl Default for Autorouter {
    fn default() -> Self {
        Self::new()
    }
}

impl Autorouter {
    pub fn new() -> Self {
        Self {
            kicad: KicadEngine::new(),
        }
    }

    pub fn route(&mut self, pcb: &Path, routed: &Path) -> Result<RouteResult> {
        let python = kicad_python()?;
        let specctra = script("specctra.py");
        let work = temp_dir("humming-route")?;
        let dsn = work.join("board.dsn");
        let ses = work.join("routed.ses");
        let candidate = work.join("routed.kicad_pcb");

        let pcb_s = pcb.to_string_lossy();
        let spec_s = specctra.to_string_lossy();
        let dsn_s = dsn.to_string_lossy();
        let export = run_path(
            &python,
            &[
                spec_s.as_ref(),
                "export-dsn",
                pcb_s.as_ref(),
                dsn_s.as_ref(),
            ],
        )?;
        if export.code != 0 || !dsn.exists() {
            bail!(
                "DSN export failed: {}",
                if export.stderr.trim().is_empty() {
                    export.stdout.trim()
                } else {
                    export.stderr.trim()
                }
            );
        }

        let board =
            read_dsn(&std::fs::read_to_string(&dsn)?).context("failed to parse exported DSN")?;
        let started = Instant::now();
        let mut result = route_native(&board, &RouterConfig::default(), &mut SilentCallbacks)
            .context("native routing failed")?;
        let wall_ms = started.elapsed().as_millis().min(u64::MAX as u128) as u64;
        let error_violations = result
            .violations
            .iter()
            .filter(|violation| violation.severity == Severity::Error)
            .count();
        ensure_native_success(result.unrouted.len(), error_violations)?;
        let metrics = NativeRouteMetrics::from_routing(&result.metrics, wall_ms);
        let ses_text = write_ses(&board, &result.routes)?;
        result.reproducibility.output_hash = Some(hash_bytes(ses_text.as_bytes()));
        std::fs::write(&ses, ses_text).context("failed to write routed SES")?;

        let ses_s = ses.to_string_lossy();
        let candidate_s = candidate.to_string_lossy();
        let import = run_path(
            &python,
            &[
                spec_s.as_ref(),
                "import-ses",
                pcb_s.as_ref(),
                ses_s.as_ref(),
                candidate_s.as_ref(),
            ],
        )?;
        if import.code != 0 || !candidate.exists() {
            bail!(
                "SES import failed: {}",
                if import.stderr.trim().is_empty() {
                    import.stdout.trim()
                } else {
                    import.stderr.trim()
                }
            );
        }

        let drc = self
            .kicad
            .drc(&candidate)
            .context("DRC after native autorouting failed")?;
        ensure_drc_success(drc.errors, drc.unconnected)?;
        atomic_copy(&candidate, routed)?;
        Ok(RouteResult {
            unconnected: drc.unconnected,
            errors: drc.errors,
            routed_path: routed.to_path_buf(),
            metrics: Some(metrics),
            reproducibility: Some(result.reproducibility),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::{atomic_copy, ensure_drc_success, ensure_native_success};
    use crate::process::temp_dir;
    use std::path::Path;

    #[test]
    fn publication_requires_complete_native_routing_and_clean_drc() {
        assert!(ensure_native_success(0, 0).is_ok());
        assert!(ensure_native_success(1, 0).is_err());
        assert!(ensure_native_success(0, 1).is_err());
        assert!(ensure_drc_success(0, 0).is_ok());
        assert!(ensure_drc_success(1, 0).is_err());
        assert!(ensure_drc_success(0, 1).is_err());
    }

    #[test]
    fn atomic_copy_preserves_the_previous_output_on_failure() {
        let directory = temp_dir("humming-atomic-route").unwrap();
        let source = directory.join("source.kicad_pcb");
        let destination = directory.join("destination.kicad_pcb");
        std::fs::write(&source, b"new").unwrap();
        std::fs::write(&destination, b"old").unwrap();

        atomic_copy(&source, &destination).unwrap();
        assert_eq!(std::fs::read(&destination).unwrap(), b"new");
        assert!(atomic_copy(Path::new("missing.kicad_pcb"), &destination).is_err());
        assert_eq!(std::fs::read(&destination).unwrap(), b"new");
        assert_eq!(std::fs::read_dir(&directory).unwrap().count(), 2);
    }
}
