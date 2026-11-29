use clap::Parser;
use std::error::Error;
use std::path::PathBuf;

#[derive(Parser)]
#[command(name = "humming-router-bench", version)]
struct Args {
    #[arg(long)]
    cases: PathBuf,
    #[arg(long)]
    out: PathBuf,
    #[arg(long)]
    update_baseline: bool,
}

fn main() -> Result<(), Box<dyn Error>> {
    let args = Args::parse();
    humming_router_cli::run_bench(&args.cases, &args.out, args.update_baseline)
}
