use crate::paths::{kicad_cli, schematic_python, script};
use crate::process::{ensure_ok, run_path, temp_dir};
use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Serialize, Deserialize)]
pub struct SchematicBuildResult {
    pub components: usize,
    pub nets: usize,
    pub labels: usize,
    #[serde(rename = "noConnects")]
    pub no_connects: usize,
    #[serde(rename = "schematicPath")]
    pub schematic_path: PathBuf,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ErcViolation {
    #[serde(default)]
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub severity: String,
    #[serde(default)]
    pub description: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ErcResult {
    pub errors: usize,
    pub warnings: usize,
    pub violations: Vec<ErcViolation>,
}

#[derive(Debug, Serialize)]
pub struct PdfResult {
    #[serde(rename = "pdfPath")]
    pub pdf_path: PathBuf,
}

#[derive(Debug, Serialize)]
pub struct SvgResult {
    #[serde(rename = "svgPath")]
    pub svg_path: PathBuf,
}

#[derive(Deserialize, Default)]
struct ErcReport {
    #[serde(default)]
    sheets: Vec<ErcSheet>,
}

#[derive(Deserialize, Default)]
struct ErcSheet {
    #[serde(default)]
    violations: Vec<ErcViolation>,
}

pub struct SchematicBuilder;

impl Default for SchematicBuilder {
    fn default() -> Self {
        Self::new()
    }
}

impl SchematicBuilder {
    pub fn new() -> Self {
        Self
    }

    pub fn build(&self, plan: &Path, out: &Path) -> Result<SchematicBuildResult> {
        if let Some(parent) = out.parent() {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("failed to create schematic dir {}", parent.display()))?;
        }
        let python = schematic_python()?;
        let build_script = script("build_schematic.py");
        let build_s = build_script.to_string_lossy();
        let plan_s = plan.to_string_lossy();
        let out_s = out.to_string_lossy();
        let output = run_path(
            &python,
            &[build_s.as_ref(), plan_s.as_ref(), out_s.as_ref()],
        )?;
        ensure_ok(&output, "Schematic build")?;
        let last = output
            .stdout
            .lines()
            .rfind(|line| !line.trim().is_empty())
            .context("schematic builder produced no summary")?;
        serde_json::from_str(last)
            .with_context(|| format!("failed to parse schematic builder summary: {last}"))
    }

    pub fn erc(&self, schematic: &Path) -> Result<ErcResult> {
        let cli = kicad_cli()?;
        let dir = temp_dir("humming-erc")?;
        let report_path = dir.join("erc.json");
        let schematic_s = schematic.to_string_lossy();
        let report_s = report_path.to_string_lossy();
        let output = run_path(
            &cli,
            &[
                "sch",
                "erc",
                "--format",
                "json",
                "--severity-all",
                "-o",
                report_s.as_ref(),
                schematic_s.as_ref(),
            ],
        )?;
        if !report_path.exists() {
            bail!(
                "ERC produced no report (exit {}): {}",
                output.code,
                output.stderr.trim()
            );
        }
        let text = std::fs::read_to_string(&report_path)
            .with_context(|| format!("failed to read ERC report {}", report_path.display()))?;
        let report: ErcReport = serde_json::from_str(&text)
            .with_context(|| format!("failed to parse ERC report {}", report_path.display()))?;
        let violations: Vec<ErcViolation> = report
            .sheets
            .into_iter()
            .flat_map(|sheet| sheet.violations)
            .collect();
        let errors = violations.iter().filter(|v| v.severity == "error").count();
        let warnings = violations
            .iter()
            .filter(|v| v.severity == "warning")
            .count();
        Ok(ErcResult {
            errors,
            warnings,
            violations,
        })
    }

    pub fn export_pdf(&self, schematic: &Path, out: &Path) -> Result<PdfResult> {
        let cli = kicad_cli()?;
        if let Some(parent) = out.parent() {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("failed to create PDF dir {}", parent.display()))?;
        }
        let schematic_s = schematic.to_string_lossy();
        let out_s = out.to_string_lossy();
        let output = run_path(
            &cli,
            &[
                "sch",
                "export",
                "pdf",
                "-o",
                out_s.as_ref(),
                schematic_s.as_ref(),
            ],
        )?;
        ensure_ok(&output, "Schematic PDF export")?;
        if !out.exists() {
            bail!("schematic PDF export produced no file at {}", out.display());
        }
        Ok(PdfResult {
            pdf_path: out.to_path_buf(),
        })
    }

    pub fn export_svg(&self, schematic: &Path, out: &Path) -> Result<SvgResult> {
        let cli = kicad_cli()?;
        if let Some(parent) = out.parent() {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("failed to create SVG dir {}", parent.display()))?;
        }
        let work = temp_dir("humming-svg")?;
        let work_s = work.to_string_lossy();
        let schematic_s = schematic.to_string_lossy();
        let output = run_path(
            &cli,
            &[
                "sch",
                "export",
                "svg",
                "--exclude-drawing-sheet",
                "-o",
                work_s.as_ref(),
                schematic_s.as_ref(),
            ],
        )?;
        ensure_ok(&output, "Schematic SVG export")?;
        let svg = std::fs::read_dir(&work)
            .with_context(|| format!("failed to read SVG export dir {}", work.display()))?
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .find(|path| path.extension().is_some_and(|ext| ext == "svg"))
            .context("schematic SVG export produced no SVG file")?;
        std::fs::copy(&svg, out)
            .with_context(|| format!("failed to copy SVG export to {}", out.display()))?;
        Ok(SvgResult {
            svg_path: out.to_path_buf(),
        })
    }
}
