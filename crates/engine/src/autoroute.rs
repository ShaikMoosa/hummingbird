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

fn freerouting_args(dsn: &Path, ses: &Path) -> Vec<String> {
    vec![
        "-de".into(),
        dsn.to_string_lossy().into_owned(),
        "-do".into(),
        ses.to_string_lossy().into_owned(),
        "-mp".into(),
        "3".into(),
        "-mt".into(),
        "1".into(),
        "-is".into(),
        "sequential".into(),
    ]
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
        let mut args = vec!["-jar".to_string(), jar_s.into_owned()];
        args.extend(freerouting_args(&dsn, &ses));
        let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let route = run("java", &arg_refs)?;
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

#[cfg(test)]
mod tests {
    use super::freerouting_args;
    use std::path::Path;

    #[test]
    fn freerouting_uses_deterministic_single_threaded_selection() {
        let args = freerouting_args(Path::new("board.dsn"), Path::new("board.ses"));
        assert_eq!(args, vec![
            "-de", "board.dsn",
            "-do", "board.ses",
            "-mp", "3",
            "-mt", "1",
            "-is", "sequential",
        ]);
    }
}
