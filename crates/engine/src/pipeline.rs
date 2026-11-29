use crate::autoroute::Autorouter;
use crate::builder::{BoardBuilder, BuildResult};
use crate::kicad::{DrcResult, GerberResult, KicadEngine};
use crate::parts::PartsCatalog;
use crate::schematic::{ErcResult, SchematicBuildResult, SchematicBuilder};
use anyhow::{Context, Result};
use serde::Serialize;
use std::path::Path;

#[derive(Serialize)]
pub struct SchematicPipelineResult {
    pub build: SchematicBuildResult,
    pub erc: ErcResult,
}

#[derive(Serialize)]
pub struct PipelineResult {
    pub parts: usize,
    pub schematic: SchematicPipelineResult,
    pub build: BuildResult,
    pub route: crate::autoroute::RouteResult,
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
        let schematic_path = out.join("design.kicad_sch");
        let schematic_build = SchematicBuilder::new().build(plan, &schematic_path)?;
        let schematic_erc = SchematicBuilder::new().erc(&schematic_path)?;
        if schematic_erc.errors > 0 {
            anyhow::bail!(
                "generated schematic failed ERC with {} errors",
                schematic_erc.errors
            );
        }
        let unrouted = out.join("unrouted.kicad_pcb");
        let build = BoardBuilder::new().build(plan, &unrouted)?;
        let routed = out.join("routed.kicad_pcb");
        let route = Autorouter::new().route(&unrouted, &routed)?;
        let mut engine = KicadEngine::new();
        let drc = engine.drc(&routed)?;
        let export = engine.export_gerbers(&routed, &out.join("gerbers"))?;
        Ok(PipelineResult {
            parts: catalog.size(),
            schematic: SchematicPipelineResult {
                build: schematic_build,
                erc: schematic_erc,
            },
            build,
            route,
            drc,
            export,
        })
    }
}
