use crate::process::{run, run_path};
use anyhow::{bail, Result};
use std::path::{Path, PathBuf};

pub fn repo_root() -> PathBuf {
    if let Ok(root) = std::env::var("HUM_ROOT") {
        return PathBuf::from(root);
    }
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(2)
        .expect("crate manifest has a repo root")
        .to_path_buf()
}

pub fn kicad_cli() -> Result<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(path) = std::env::var("KICAD_CLI") {
        candidates.push(PathBuf::from(path));
    }
    candidates.push(PathBuf::from("kicad-cli"));
    candidates.push(PathBuf::from(
        r"C:\Program Files\KiCad\10.0\bin\kicad-cli.exe",
    ));
    candidates.push(PathBuf::from(
        r"C:\Program Files\KiCad\9.0\bin\kicad-cli.exe",
    ));
    candidates.push(PathBuf::from(
        r"C:\Program Files\KiCad\8.0\bin\kicad-cli.exe",
    ));
    candidates.push(PathBuf::from("/usr/bin/kicad-cli"));
    candidates.push(PathBuf::from(
        "/Applications/KiCad/KiCad.app/Contents/MacOS/kicad-cli",
    ));

    for candidate in candidates {
        let probe = if candidate.is_absolute() {
            run_path(&candidate, &["--version"])
        } else {
            run(candidate.to_string_lossy().as_ref(), &["--version"])
        };
        if probe.map(|o| o.code == 0).unwrap_or(false) {
            return Ok(candidate);
        }
    }
    bail!("kicad-cli not found. Install KiCad 8+ or set KICAD_CLI.")
}

pub fn kicad_python() -> Result<PathBuf> {
    if let Ok(path) = std::env::var("KICAD_PYTHON") {
        return Ok(PathBuf::from(path));
    }
    let candidates = [
        PathBuf::from(r"C:\Program Files\KiCad\10.0\bin\python.exe"),
        PathBuf::from(r"C:\Program Files\KiCad\9.0\bin\python.exe"),
        PathBuf::from("/usr/bin/python3"),
    ];
    for candidate in candidates {
        if candidate.exists() {
            return Ok(candidate);
        }
    }
    bail!("KiCad python not found; set KICAD_PYTHON.")
}

pub fn schematic_python() -> Result<PathBuf> {
    if let Ok(path) = std::env::var("HUM_SCHEMATIC_PYTHON") {
        return Ok(PathBuf::from(path));
    }
    let root = repo_root();
    let candidates = [
        root.join(".venv-sch").join("Scripts").join("python.exe"),
        root.join(".venv-sch").join("bin").join("python"),
    ];
    for candidate in candidates {
        if candidate.exists() {
            return Ok(candidate);
        }
    }
    bail!("schematic Python venv not found. Run npm run schematic:setup.");
}

pub fn freerouting_jar() -> Result<PathBuf> {
    let jar = std::env::var("FREEROUTING_JAR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| repo_root().join("tools").join("freerouting-1.9.0.jar"));
    if !jar.exists() {
        bail!("Freerouting jar not found at {}", jar.display());
    }
    Ok(jar)
}

pub fn script(name: &str) -> PathBuf {
    repo_root().join("scripts").join(name)
}

pub fn fixture(name: &str) -> PathBuf {
    repo_root().join("fixtures").join(name)
}
