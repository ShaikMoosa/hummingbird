use crate::autoroute::Autorouter;
use crate::builder::{BoardBuilder, BuildResult};
use crate::kicad::{DrcResult, GerberResult, KicadEngine};
use crate::parts::PartsCatalog;
use anyhow::{Context, Result};
use serde::Serialize;
use std::path::Path;

#[derive(Serialize)]
pub struct PipelineResult {
    pub parts: usize,
    pub build: BuildResult,
    pub drc: DrcResult,
    pub export: GerberResult,
}

pub struct DesignPipeline;

impl Default for DesignPipeline {
    fn default() -> Self {
        Self::new()
    }
}

impl DesignPipeline {
    pub fn new() -> Self {
        Self
    }

    pub fn run(&self, plan: &Path, parts: &Path, out: &Path) -> Result<PipelineResult> {
        std::fs::create_dir_all(out)
            .with_context(|| format!("failed to create pipeline output {}", out.display()))?;
        let catalog = PartsCatalog::from_file(parts)?;
        let unrouted = out.join("unrouted.kicad_pcb");
        let build = BoardBuilder::new().build(plan, &unrouted)?;
        let routed = out.join("routed.kicad_pcb");
        Autorouter::new().route(&unrouted, &routed)?;
        let mut engine = KicadEngine::new();
        let drc = engine.drc(&routed)?;
        let export = engine.export_gerbers(&routed, &out.join("gerbers"))?;
        Ok(PipelineResult {
            parts: catalog.size(),
            build,
            drc,
            export,
        })
    }
}
