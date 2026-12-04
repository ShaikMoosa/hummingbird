use anyhow::{bail, Context, Result};
use std::ffi::OsStr;
use std::io::Read;
use std::ops::Deref;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Default ceiling for one child process (kicad-cli, KiCad Python). A hung tool, such as a Windows modal
/// dialog, must fail the command instead of blocking the caller forever. Override with
/// `HUM_PROCESS_TIMEOUT_SECS`.
const DEFAULT_TIMEOUT: Duration = Duration::from_secs(600);
const POLL_INTERVAL: Duration = Duration::from_millis(50);
/// How long to wait for the output pipes to close once the child itself has exited or been killed.
const DRAIN_GRACE: Duration = Duration::from_secs(5);

#[derive(Debug)]
pub struct CommandOutput {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

impl CommandOutput {
    /// The stream worth showing when a command fails: stderr, or stdout when stderr is empty.
    pub fn failure_text(&self) -> &str {
        if self.stderr.trim().is_empty() {
            self.stdout.trim()
        } else {
            self.stderr.trim()
        }
    }
}

pub fn default_timeout() -> Duration {
    std::env::var("HUM_PROCESS_TIMEOUT_SECS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .filter(|secs| *secs > 0)
        .map(Duration::from_secs)
        .unwrap_or(DEFAULT_TIMEOUT)
}

/// Run `cmd` with `args` under the default timeout and capture its output.
pub fn run(cmd: impl AsRef<OsStr>, args: &[&str]) -> Result<CommandOutput> {
    run_with_timeout(cmd, args, default_timeout())
}

/// Run `cmd` with `args`, killing it and returning an error if it outlives `timeout`.
pub fn run_with_timeout(
    cmd: impl AsRef<OsStr>,
    args: &[&str],
    timeout: Duration,
) -> Result<CommandOutput> {
    let cmd = cmd.as_ref();
    let label = cmd.to_string_lossy().into_owned();
    let mut child = Command::new(cmd)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .with_context(|| format!("failed to start {label}"))?;
    // Drain both pipes on their own threads so a chatty child cannot fill a pipe and stall.
    let stdout = drain(child.stdout.take());
    let stderr = drain(child.stderr.take());
    let status = wait_with_deadline(&mut child, timeout);
    // The child is gone by now, but a process it started can still hold the pipes open, and a reader
    // would then wait for that process instead of the deadline. Its output is cut short instead.
    let drain_deadline = Instant::now() + DRAIN_GRACE;
    let stdout = collect(stdout, drain_deadline);
    let stderr = collect(stderr, drain_deadline);
    let Some(status) = status? else {
        bail!(
            "{label} timed out after {}s and was killed",
            timeout.as_secs()
        );
    };
    Ok(CommandOutput {
        code: status.code().unwrap_or(-1),
        stdout,
        stderr,
    })
}

/// Read `pipe` to the end on its own thread; the text arrives on the returned channel.
fn drain<R: Read + Send + 'static>(pipe: Option<R>) -> Option<Receiver<String>> {
    pipe.map(|mut pipe| {
        let (sender, receiver) = mpsc::channel();
        thread::spawn(move || {
            let mut bytes = Vec::new();
            let _ = pipe.read_to_end(&mut bytes);
            let _ = sender.send(String::from_utf8_lossy(&bytes).into_owned());
        });
        receiver
    })
}

/// The drained text, or an empty string if the pipe is still open at `deadline`. The reader thread is then
/// left to finish on its own when the last process holding the pipe exits.
fn collect(receiver: Option<Receiver<String>>, deadline: Instant) -> String {
    receiver
        .and_then(|receiver| {
            receiver
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .ok()
        })
        .unwrap_or_default()
}

/// `Ok(None)` means the deadline passed and the child was killed.
fn wait_with_deadline(
    child: &mut Child,
    timeout: Duration,
) -> Result<Option<std::process::ExitStatus>> {
    let deadline = Instant::now() + timeout;
    loop {
        if let Some(status) = child.try_wait().context("failed to wait for child")? {
            return Ok(Some(status));
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Ok(None);
        }
        thread::sleep(POLL_INTERVAL);
    }
}

pub fn ensure_ok(output: &CommandOutput, label: &str) -> Result<()> {
    if output.code != 0 {
        bail!(
            "{label} failed (exit {}): {}",
            output.code,
            output.failure_text()
        );
    }
    Ok(())
}

/// A scratch directory under the system temp dir that is removed when dropped.
#[derive(Debug)]
pub struct TempDir(PathBuf);

impl TempDir {
    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Deref for TempDir {
    type Target = Path;
    fn deref(&self) -> &Path {
        &self.0
    }
}

impl AsRef<Path> for TempDir {
    fn as_ref(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub fn temp_dir(prefix: &str) -> Result<TempDir> {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .context("system clock before epoch")?
        .as_nanos();
    let path = std::env::temp_dir().join(format!("{prefix}-{}-{nanos}", std::process::id()));
    std::fs::create_dir_all(&path)
        .with_context(|| format!("failed to create temp dir {}", path.display()))?;
    Ok(TempDir(path))
}

#[cfg(test)]
mod tests {
    use super::{run, run_with_timeout, temp_dir};
    use std::time::{Duration, Instant};

    fn sleep_command() -> (&'static str, Vec<&'static str>) {
        if cfg!(windows) {
            (
                "powershell",
                vec!["-NoProfile", "-Command", "Start-Sleep -Seconds 30"],
            )
        } else {
            ("sleep", vec!["30"])
        }
    }

    #[test]
    fn a_hung_child_is_killed_at_the_deadline() {
        let (cmd, args) = sleep_command();
        let started = Instant::now();
        let error = run_with_timeout(cmd, &args, Duration::from_millis(500)).unwrap_err();
        assert!(error.to_string().contains("timed out"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(20));
    }

    /// A shell that starts a grandchild sharing its stdout and stderr, then runs `then` itself.
    fn parent_of_pipe_holder(then: &'static str) -> (&'static str, Vec<String>) {
        if cfg!(windows) {
            (
                "powershell",
                vec![
                    "-NoProfile".into(),
                    "-Command".into(),
                    format!("Start-Process powershell -ArgumentList '-NoProfile','-Command','Start-Sleep 20' -NoNewWindow; {then}"),
                ],
            )
        } else {
            ("sh", vec!["-c".into(), format!("sleep 20 & {then}")])
        }
    }

    #[test]
    fn a_grandchild_holding_the_pipes_cannot_stall_a_timeout() {
        let then = if cfg!(windows) {
            "Start-Sleep 20"
        } else {
            "sleep 20"
        };
        let (cmd, args) = parent_of_pipe_holder(then);
        let args: Vec<&str> = args.iter().map(String::as_str).collect();
        let started = Instant::now();
        let error = run_with_timeout(cmd, &args, Duration::from_secs(2)).unwrap_err();
        assert!(error.to_string().contains("timed out"), "{error}");
        assert!(
            started.elapsed() < Duration::from_secs(15),
            "took {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn a_grandchild_holding_the_pipes_cannot_stall_a_normal_exit() {
        let (cmd, args) = parent_of_pipe_holder("exit 0");
        let args: Vec<&str> = args.iter().map(String::as_str).collect();
        let started = Instant::now();
        let output = run_with_timeout(cmd, &args, Duration::from_secs(60)).unwrap();
        assert_eq!(output.code, 0);
        assert!(
            started.elapsed() < Duration::from_secs(15),
            "took {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn output_and_exit_code_are_captured() {
        let (cmd, args) = if cfg!(windows) {
            ("cmd", vec!["/C", "echo out & echo err 1>&2 & exit 3"])
        } else {
            ("sh", vec!["-c", "echo out; echo err >&2; exit 3"])
        };
        let output = run(cmd, &args).unwrap();
        assert_eq!(output.code, 3);
        assert_eq!(output.stdout.trim(), "out");
        assert_eq!(output.stderr.trim(), "err");
        assert_eq!(output.failure_text(), "err");
    }

    #[test]
    fn temp_dirs_are_removed_on_drop() {
        let dir = temp_dir("humming-temp-drop").unwrap();
        let path = dir.path().to_path_buf();
        std::fs::write(dir.join("file.txt"), b"x").unwrap();
        assert!(path.exists());
        drop(dir);
        assert!(!path.exists());
    }
}
