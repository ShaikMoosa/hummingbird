use crate::paths::{fixture, kicad_python, script};
use crate::process::{ensure_ok, run_path};
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Serialize, Deserialize)]
pub struct BuildResult {
    pub components: usize,
    pub nets: usize,
    pub unconnected: usize,
    #[serde(rename = "boardPath")]
    pub board_path: PathBuf,
}

#[derive(Deserialize)]
struct BuildSummary {
    components: usize,
    nets: usize,
    unconnected: usize,
}

pub struct BoardBuilder;

impl Default for BoardBuilder {
    fn default() -> Self {
        Self::new()
    }
}

impl BoardBuilder {
    pub fn new() -> Self {
        Self
    }

    pub fn build(&self, plan: &Path, out: &Path) -> Result<BuildResult> {
        if let Some(parent) = out.parent() {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("failed to create output dir {}", parent.display()))?;
        }
        let python = kicad_python()?;
        let build_script = script("build_board.py");
        let template = fixture("empty-board.kicad_pcb");
        let build_s = build_script.to_string_lossy();
        let template_s = template.to_string_lossy();
        let plan_s = plan.to_string_lossy();
        let out_s = out.to_string_lossy();
        let output = run_path(
            &python,
            &[
                build_s.as_ref(),
                plan_s.as_ref(),
                template_s.as_ref(),
                out_s.as_ref(),
            ],
        )?;
        ensure_ok(&output, "Board build")?;
        let last = output
            .stdout
            .lines()
            .rfind(|line| !line.trim().is_empty())
            .context("board builder produced no summary")?;
        let summary: BuildSummary = serde_json::from_str(last)
            .with_context(|| format!("failed to parse board builder summary: {last}"))?;
        Ok(BuildResult {
            components: summary.components,
            nets: summary.nets,
            unconnected: summary.unconnected,
            board_path: out.to_path_buf(),
        })
    }
}
