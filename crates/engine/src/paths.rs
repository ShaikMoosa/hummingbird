use crate::process::run_with_timeout;
use anyhow::{bail, Result};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// A `--version` probe should answer in seconds; a candidate that hangs is skipped, not waited on.
const PROBE_TIMEOUT: Duration = Duration::from_secs(30);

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
        let probe = run_with_timeout(&candidate, &["--version"], PROBE_TIMEOUT);
        if probe.map(|o| o.code == 0).unwrap_or(false) {
            return Ok(candidate);
        }
    }
    bail!("kicad-cli not found. Install KiCad 8+ or set KICAD_CLI.")
}

/// KiCad's Python: `KICAD_PYTHON` if set, else the one shipped beside the `kicad-cli` that was found
/// (wherever KiCad is installed, including a `kicad-cli` on `PATH`), else the stock install locations.
pub fn kicad_python() -> Result<PathBuf> {
    if let Ok(path) = std::env::var("KICAD_PYTHON") {
        return Ok(PathBuf::from(path));
    }
    let beside_cli = kicad_cli()
        .ok()
        .and_then(|cli| absolute_command(&cli, std::env::var_os("PATH").as_deref()))
        .map(|cli| python_beside(&cli))
        .unwrap_or_default();
    let defaults = [
        PathBuf::from(r"C:\Program Files\KiCad\10.0\bin\python.exe"),
        PathBuf::from(r"C:\Program Files\KiCad\9.0\bin\python.exe"),
        PathBuf::from("/usr/bin/python3"),
    ];
    for candidate in beside_cli.into_iter().chain(defaults) {
        if candidate.exists() {
            return Ok(candidate);
        }
    }
    bail!("KiCad python not found; set KICAD_PYTHON.")
}

/// Where KiCad ships its Python relative to `kicad-cli`: the same `bin` folder on Windows, and the bundled
/// framework inside `KiCad.app` on macOS. Linux packages use the system Python, found by the defaults.
fn python_beside(cli: &Path) -> Vec<PathBuf> {
    let Some(dir) = cli.parent() else {
        return Vec::new();
    };
    vec![
        dir.join("python.exe"),
        dir.join("..")
            .join("Frameworks")
            .join("Python.framework")
            .join("Versions")
            .join("Current")
            .join("bin")
            .join("python3"),
    ]
}

/// `command` as an absolute path: itself if it already is one, else the first match on `path_var`
/// (trying `.exe` too), the way the shell would run it.
fn absolute_command(command: &Path, path_var: Option<&std::ffi::OsStr>) -> Option<PathBuf> {
    if command.is_absolute() {
        return Some(command.to_path_buf());
    }
    std::env::split_paths(path_var?).find_map(|dir| {
        [command.to_path_buf(), command.with_extension("exe")]
            .into_iter()
            .map(|name| dir.join(name))
            .find(|candidate| candidate.is_file())
    })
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

pub fn script(name: &str) -> PathBuf {
    repo_root().join("scripts").join(name)
}

pub fn fixture(name: &str) -> PathBuf {
    repo_root().join("fixtures").join(name)
}

#[cfg(test)]
mod tests {
    use super::{absolute_command, python_beside};
    use std::path::Path;

    #[test]
    fn python_is_looked_for_beside_kicad_cli_wherever_kicad_lives() {
        let candidates = python_beside(Path::new("D:/Tools/KiCad-custom/bin/kicad-cli.exe"));
        assert_eq!(
            candidates[0],
            Path::new("D:/Tools/KiCad-custom/bin/python.exe")
        );
        let mac = python_beside(Path::new(
            "/Applications/KiCad/KiCad.app/Contents/MacOS/kicad-cli",
        ));
        assert!(mac[1].ends_with("Frameworks/Python.framework/Versions/Current/bin/python3"));
    }

    #[test]
    fn a_kicad_cli_found_on_path_resolves_to_its_install_folder() {
        let dir = std::env::temp_dir().join(format!("humming-path-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("kicad-cli.exe"), b"").unwrap();
        let path_var = std::env::join_paths([Path::new("/nonexistent"), dir.as_path()]).unwrap();
        let found = absolute_command(Path::new("kicad-cli"), Some(&path_var)).unwrap();
        assert_eq!(found, dir.join("kicad-cli.exe"));
        assert!(absolute_command(Path::new("not-a-tool"), Some(&path_var)).is_none());
        let _ = std::fs::remove_dir_all(dir);
    }
}
