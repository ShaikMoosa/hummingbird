use crate::paths::kicad_cli;
use crate::process::{ensure_ok, run_path, temp_dir};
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
pub struct PcbSvgResult {
    #[serde(rename = "svgPath")]
    pub svg_path: PathBuf,
}

#[derive(Deserialize, Default)]
struct RawReport {
    #[serde(default)]
    violations: Vec<DrcViolation>,
    #[serde(default)]
    unconnected: Vec<serde_json::Value>,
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
        let output = run_path(&cli, &["--version"])?;
        ensure_ok(&output, "kicad-cli version")?;
        Ok(output.stdout.trim().to_string())
    }

    pub fn drc(&mut self, pcb: &Path) -> Result<DrcResult> {
        let cli = self.resolve_cli()?;
        let dir = temp_dir("humming-drc")?;
        let report_path = dir.join("drc.json");
        let pcb_s = pcb.to_string_lossy();
        let report_s = report_path.to_string_lossy();
        let output = run_path(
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
        let report: RawReport = serde_json::from_str(&text)
            .with_context(|| format!("failed to parse DRC report {}", report_path.display()))?;
        let errors = report
            .violations
            .iter()
            .filter(|v| v.severity == "error")
            .count();
        let warnings = report
            .violations
            .iter()
            .filter(|v| v.severity == "warning")
            .count();
        Ok(DrcResult {
            errors,
            unconnected: report.unconnected.len(),
            warnings,
            violations: report.violations,
        })
    }

    pub fn export_gerbers(&mut self, pcb: &Path, out: &Path) -> Result<GerberResult> {
        let cli = self.resolve_cli()?;
        std::fs::create_dir_all(out)
            .with_context(|| format!("failed to create export dir {}", out.display()))?;
        let mut out_s = out.to_string_lossy().into_owned();
        if !out_s.ends_with(std::path::MAIN_SEPARATOR) {
            out_s.push(std::path::MAIN_SEPARATOR);
        }
        let pcb_s = pcb.to_string_lossy();
        let output = run_path(
            &cli,
            &["pcb", "export", "gerbers", "-o", &out_s, pcb_s.as_ref()],
        )?;
        ensure_ok(&output, "Gerber export")?;
        let mut files = Vec::new();
        for entry in std::fs::read_dir(out)
            .with_context(|| format!("failed to read export dir {}", out.display()))?
        {
            let entry = entry?;
            files.push(entry.file_name().to_string_lossy().into_owned());
        }
        files.sort();
        Ok(GerberResult {
            files,
            output_dir: out.to_path_buf(),
        })
    }

    pub fn export_drill(&mut self, pcb: &Path, out: &Path) -> Result<DrillResult> {
        let cli = self.resolve_cli()?;
        std::fs::create_dir_all(out)
            .with_context(|| format!("failed to create drill dir {}", out.display()))?;
        let mut out_s = out.to_string_lossy().into_owned();
        if !out_s.ends_with(std::path::MAIN_SEPARATOR) {
            out_s.push(std::path::MAIN_SEPARATOR);
        }
        let pcb_s = pcb.to_string_lossy();
        let output = run_path(
            &cli,
            &["pcb", "export", "drill", "-o", &out_s, pcb_s.as_ref()],
        )?;
        ensure_ok(&output, "Drill export")?;
        let mut files = Vec::new();
        for entry in std::fs::read_dir(out)
            .with_context(|| format!("failed to read drill dir {}", out.display()))?
        {
            let entry = entry?;
            files.push(entry.file_name().to_string_lossy().into_owned());
        }
        files.sort();
        Ok(DrillResult {
            files,
            output_dir: out.to_path_buf(),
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
        let output = run_path(&cli, &args)?;
        ensure_ok(&output, "PCB SVG export")?;
        if !out.exists() {
            bail!("PCB SVG export produced no file {}", out.display());
        }
        Ok(PcbSvgResult {
            svg_path: out.to_path_buf(),
        })
    }
}
