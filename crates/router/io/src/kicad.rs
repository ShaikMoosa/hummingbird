use std::path::Path;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommandSpec {
    pub program: String,
    pub args: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct KicadBridge {
    program: String,
    script: String,
}

impl KicadBridge {
    pub fn new(program: impl Into<String>, script: impl Into<String>) -> Self {
        Self {
            program: program.into(),
            script: script.into(),
        }
    }

    pub fn export_dsn(&self, pcb: &Path, dsn: &Path) -> CommandSpec {
        CommandSpec {
            program: self.program.clone(),
            args: vec![
                self.script.clone(),
                "export-dsn".into(),
                pcb.to_string_lossy().into_owned(),
                dsn.to_string_lossy().into_owned(),
            ],
        }
    }

    pub fn import_ses(&self, pcb: &Path, ses: &Path, out: &Path) -> CommandSpec {
        CommandSpec {
            program: self.program.clone(),
            args: vec![
                self.script.clone(),
                "import-ses".into(),
                pcb.to_string_lossy().into_owned(),
                ses.to_string_lossy().into_owned(),
                out.to_string_lossy().into_owned(),
            ],
        }
    }
}
