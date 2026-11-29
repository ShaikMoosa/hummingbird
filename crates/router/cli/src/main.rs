use clap::{Parser, Subcommand};
use std::error::Error;
use std::path::PathBuf;

#[derive(Parser)]
#[command(name = "humming-router", version)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    Inspect {
        #[arg(long)]
        dsn: PathBuf,
    },
    Bench {
        #[arg(long)]
        cases: PathBuf,
        #[arg(long)]
        out: PathBuf,
        #[arg(long)]
        update_baseline: bool,
    },
    RouteNative {
        #[arg(long)]
        dsn: PathBuf,
        #[arg(long)]
        out: PathBuf,
    },
}

fn main() -> Result<(), Box<dyn Error>> {
    match Cli::parse().command {
        Command::Inspect { dsn } => {
            println!(
                "{}",
                serde_json::to_string(&humming_router_cli::run_inspect(&dsn)?)?
            );
        }
        Command::Bench {
            cases,
            out,
            update_baseline,
        } => humming_router_cli::run_bench(&cases, &out, update_baseline)?,
        Command::RouteNative { dsn, out } => {
            humming_router_cli::run_route_native(&dsn, &out)?;
        }
    }
    Ok(())
}
