use crate::kicad::KicadEngine;
use crate::paths::{freerouting_jar, kicad_python, script};
use crate::process::{run, run_path, temp_dir};
use anyhow::{bail, Context, Result};
use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Debug, Serialize)]
pub struct RouteResult {
    pub unconnected: usize,
    pub errors: usize,
    #[serde(rename = "routedPath")]
    pub routed_path: PathBuf,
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
        let jar = freerouting_jar()?;
        let specctra = script("specctra.py");
        let work = temp_dir("humming-route")?;
        let dsn = work.join("board.dsn");
        let ses = work.join("board.ses");

        let pcb_s = pcb.to_string_lossy();
        let spec_s = specctra.to_string_lossy();
        let dsn_s = dsn.to_string_lossy();
        let exp = run_path(
            &python,
            &[
                spec_s.as_ref(),
                "export-dsn",
                pcb_s.as_ref(),
                dsn_s.as_ref(),
            ],
        )?;
        if exp.code != 0 || !dsn.exists() {
            bail!(
                "DSN export failed: {}",
                if exp.stderr.trim().is_empty() {
                    exp.stdout.trim()
                } else {
                    exp.stderr.trim()
                }
            );
        }

        let jar_s = jar.to_string_lossy();
        let ses_s = ses.to_string_lossy();
        let route = run(
            "java",
            &[
                "-jar",
                jar_s.as_ref(),
                "-de",
                dsn_s.as_ref(),
                "-do",
                ses_s.as_ref(),
                "-mp",
                "3",
            ],
        )?;
        if !ses.exists() {
            bail!(
                "Freerouting produced no session (exit {}): {}",
                route.code,
                route.stderr.trim()
            );
        }

        let out_s = routed.to_string_lossy();
        let imp = run_path(
            &python,
            &[
                spec_s.as_ref(),
                "import-ses",
                pcb_s.as_ref(),
                ses_s.as_ref(),
                out_s.as_ref(),
            ],
        )?;
        if imp.code != 0 || !routed.exists() {
            bail!(
                "SES import failed: {}",
                if imp.stderr.trim().is_empty() {
                    imp.stdout.trim()
                } else {
                    imp.stderr.trim()
                }
            );
        }

        let drc = self
            .kicad
            .drc(routed)
            .context("DRC after autorouting failed")?;
        Ok(RouteResult {
            unconnected: drc.unconnected,
            errors: drc.errors,
            routed_path: routed.to_path_buf(),
        })
    }
}
