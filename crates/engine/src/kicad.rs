use crate::paths::kicad_cli;
use crate::process::{ensure_ok, run, temp_dir};
use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DrcViolation {
    #[serde(default)]
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub severity: String,
    #[serde(default)]
    pub description: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct DrcResult {
    pub errors: usize,
    pub unconnected: usize,
    pub warnings: usize,
    pub violations: Vec<DrcViolation>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct GerberResult {
    pub files: Vec<String>,
    #[serde(rename = "outputDir")]
    pub output_dir: PathBuf,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct DrillResult {
    pub files: Vec<String>,
    #[serde(rename = "outputDir")]
    pub output_dir: PathBuf,
}

#[derive(Debug, Serialize)]
pub struct PosResult {
    #[serde(rename = "posPath")]
    pub pos_path: PathBuf,
}

#[derive(Debug, Serialize)]
pub struct PcbSvgResult {
    #[serde(rename = "svgPath")]
    pub svg_path: PathBuf,
}

/// The parts of a `kicad-cli pcb drc --format json` report the engine reads. KiCad 8-10 write missing
/// connections under `unconnected_items`; a misspelt key here would silently count zero, so the key is
/// required rather than defaulted.
#[derive(Deserialize)]
struct RawReport {
    violations: Vec<DrcViolation>,
    unconnected_items: Vec<serde_json::Value>,
}

fn parse_drc_report(text: &str) -> Result<DrcResult> {
    let report: RawReport = serde_json::from_str(text)?;
    let count = |severity: &str| {
        report
            .violations
            .iter()
            .filter(|v| v.severity == severity)
            .count()
    };
    Ok(DrcResult {
        errors: count("error"),
        unconnected: report.unconnected_items.len(),
        warnings: count("warning"),
        violations: report.violations,
    })
}

pub struct KicadEngine {
    cli: Option<PathBuf>,
}

impl Default for KicadEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl KicadEngine {
    pub fn new() -> Self {
        Self { cli: None }
    }

    fn resolve_cli(&mut self) -> Result<PathBuf> {
        if let Some(cli) = &self.cli {
            return Ok(cli.clone());
        }
        let cli = kicad_cli()?;
        self.cli = Some(cli.clone());
        Ok(cli)
    }

    pub fn version(&mut self) -> Result<String> {
        let cli = self.resolve_cli()?;
        let output = run(&cli, &["--version"])?;
        ensure_ok(&output, "kicad-cli version")?;
        Ok(output.stdout.trim().to_string())
    }

    pub fn drc(&mut self, pcb: &Path) -> Result<DrcResult> {
        let cli = self.resolve_cli()?;
        let dir = temp_dir("humming-drc")?;
        let report_path = dir.join("drc.json");
        let pcb_s = pcb.to_string_lossy();
        let report_s = report_path.to_string_lossy();
        let output = run(
            &cli,
            &[
                "pcb",
                "drc",
                "--format",
                "json",
                "--severity-all",
                "-o",
                report_s.as_ref(),
                pcb_s.as_ref(),
            ],
        )?;
        if !report_path.exists() {
            anyhow::bail!(
                "DRC produced no report (exit {}): {}",
                output.code,
                output.stderr.trim()
            );
        }
        let text = std::fs::read_to_string(&report_path)
            .with_context(|| format!("failed to read DRC report {}", report_path.display()))?;
        parse_drc_report(&text)
            .with_context(|| format!("failed to parse DRC report {}", report_path.display()))
    }

    pub fn export_gerbers(&mut self, pcb: &Path, out: &Path) -> Result<GerberResult> {
        let files = self.export_to_dir("gerbers", "Gerber export", pcb, out)?;
        Ok(GerberResult {
            files,
            output_dir: out.to_path_buf(),
        })
    }

    pub fn export_drill(&mut self, pcb: &Path, out: &Path) -> Result<DrillResult> {
        let files = self.export_to_dir("drill", "Drill export", pcb, out)?;
        Ok(DrillResult {
            files,
            output_dir: out.to_path_buf(),
        })
    }

    /// Run `kicad-cli pcb export <kind>` into `out` and return the sorted names of the files it holds.
    fn export_to_dir(
        &mut self,
        kind: &str,
        label: &str,
        pcb: &Path,
        out: &Path,
    ) -> Result<Vec<String>> {
        let cli = self.resolve_cli()?;
        std::fs::create_dir_all(out)
            .with_context(|| format!("failed to create {kind} dir {}", out.display()))?;
        let mut out_s = out.to_string_lossy().into_owned();
        if !out_s.ends_with(std::path::MAIN_SEPARATOR) {
            out_s.push(std::path::MAIN_SEPARATOR);
        }
        let pcb_s = pcb.to_string_lossy();
        let output = run(&cli, &["pcb", "export", kind, "-o", &out_s, pcb_s.as_ref()])?;
        ensure_ok(&output, label)?;
        let mut files = Vec::new();
        for entry in std::fs::read_dir(out)
            .with_context(|| format!("failed to read {kind} dir {}", out.display()))?
        {
            files.push(entry?.file_name().to_string_lossy().into_owned());
        }
        files.sort();
        Ok(files)
    }

    /// Write the board's footprint positions (both sides, mm, CSV) as KiCad reports them, so a
    /// pick-and-place file matches the board that was fabricated rather than the plan it was built from.
    pub fn export_pos(&mut self, pcb: &Path, out: &Path) -> Result<PosResult> {
        let cli = self.resolve_cli()?;
        if let Some(parent) = out.parent() {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("failed to create position dir {}", parent.display()))?;
        }
        let pcb_s = pcb.to_string_lossy();
        let out_s = out.to_string_lossy();
        let output = run(
            &cli,
            &[
                "pcb",
                "export",
                "pos",
                "--format",
                "csv",
                "--units",
                "mm",
                "--side",
                "both",
                "-o",
                out_s.as_ref(),
                pcb_s.as_ref(),
            ],
        )?;
        ensure_ok(&output, "Position export")?;
        if !out.exists() {
            bail!("position export produced no file {}", out.display());
        }
        Ok(PosResult {
            pos_path: out.to_path_buf(),
        })
    }

    pub fn export_pcb_svg(
        &mut self,
        pcb: &Path,
        out: &Path,
        layers: &str,
        mirror: bool,
    ) -> Result<PcbSvgResult> {
        let cli = self.resolve_cli()?;
        if let Some(parent) = out.parent() {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("failed to create SVG dir {}", parent.display()))?;
        }
        let pcb_s = pcb.to_string_lossy();
        let out_s = out.to_string_lossy();
        let mut args = vec![
            "pcb",
            "export",
            "svg",
            "--mode-single",
            "--page-size-mode",
            "2",
            "--exclude-drawing-sheet",
            "--layers",
            layers,
        ];
        if mirror {
            args.push("--mirror");
        }
        args.push("-o");
        args.push(out_s.as_ref());
        args.push(pcb_s.as_ref());
        let output = run(&cli, &args)?;
        ensure_ok(&output, "PCB SVG export")?;
        if !out.exists() {
            bail!("PCB SVG export produced no file {}", out.display());
        }
        Ok(PcbSvgResult {
            svg_path: out.to_path_buf(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::parse_drc_report;

    // Trimmed from `kicad-cli 10.0.8 pcb drc --format json --severity-all` on fixtures/two-pad-board.kicad_pcb.
    const UNROUTED_REPORT: &str = r#"{
        "$schema": "https://schemas.kicad.org/drc.v1.json",
        "coordinate_units": "mm",
        "kicad_version": "10.0.8",
        "schematic_parity": [],
        "unconnected_items": [{
            "description": "Missing connection between items",
            "items": [
                {"description": "PTH pad 1 [NET1] of J1", "pos": {"x": 10.0, "y": 8.0}, "uuid": "a"},
                {"description": "PTH pad 2 [NET1] of J1", "pos": {"x": 10.0, "y": 10.54}, "uuid": "b"}
            ],
            "severity": "error",
            "type": "unconnected_items"
        }],
        "violations": [{
            "description": "Footprint does not match copy in library",
            "items": [],
            "severity": "warning",
            "type": "lib_footprint_mismatch"
        }]
    }"#;

    #[test]
    fn drc_report_counts_kicad_unconnected_items() {
        let result = parse_drc_report(UNROUTED_REPORT).unwrap();
        assert_eq!(result.unconnected, 1);
        assert_eq!(result.errors, 0);
        assert_eq!(result.warnings, 1);
        assert_eq!(result.violations.len(), 1);
    }

    #[test]
    fn drc_report_without_unconnected_items_is_an_error_not_zero() {
        assert!(parse_drc_report(r#"{"violations": [], "unconnected": []}"#).is_err());
    }
}
