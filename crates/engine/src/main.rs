use anyhow::Result;
use clap::{Args, Parser, Subcommand};
use humming_engine::autoroute::Autorouter;
use humming_engine::builder::BoardBuilder;
use humming_engine::kicad::KicadEngine;
use humming_engine::parts::PartsCatalog;
use humming_engine::pipeline::DesignPipeline;
use humming_engine::schematic::SchematicBuilder;
use std::path::PathBuf;

#[derive(Parser)]
#[command(name = "humming-engine")]
#[command(version)]
#[command(
    about = "HummingPCB engine worker — KiCad, native Rust routing, parts, board building and verification"
)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Print the KiCad CLI version.
    Version,
    /// Print where the engine finds kicad-cli and KiCad's Python (null when not found).
    Paths,
    /// Run KiCad DRC on a board.
    Drc {
        #[arg(long)]
        pcb: PathBuf,
    },
    /// Export Gerbers for a board.
    ExportGerbers {
        #[arg(long)]
        pcb: PathBuf,
        #[arg(long)]
        out: PathBuf,
    },
    /// Export Excellon drill files for a board.
    ExportDrill {
        #[arg(long)]
        pcb: PathBuf,
        #[arg(long)]
        out: PathBuf,
    },
    /// Autoroute a board with the native Rust router.
    Route {
        #[arg(long)]
        pcb: PathBuf,
        #[arg(long)]
        out: PathBuf,
    },
    /// Search or inspect the parts catalog.
    Parts(PartsArgs),
    /// Build a KiCad board from a component/net plan.
    Build {
        #[arg(long)]
        plan: PathBuf,
        #[arg(long)]
        out: PathBuf,
    },
    /// Generate a KiCad schematic from a component/net plan.
    Schematic {
        #[arg(long)]
        plan: PathBuf,
        #[arg(long)]
        out: PathBuf,
    },
    /// Run KiCad ERC on a schematic.
    SchematicErc {
        #[arg(long)]
        schematic: PathBuf,
    },
    /// Export a schematic to PDF.
    SchematicExportPdf {
        #[arg(long)]
        schematic: PathBuf,
        #[arg(long)]
        out: PathBuf,
    },
    /// Export a schematic to SVG.
    SchematicExportSvg {
        #[arg(long)]
        schematic: PathBuf,
        #[arg(long)]
        out: PathBuf,
    },
    /// Export footprint positions (both sides, mm, CSV) for pick and place.
    ExportPos {
        #[arg(long)]
        pcb: PathBuf,
        #[arg(long)]
        out: PathBuf,
    },
    /// Export a PCB layer view to SVG.
    PcbExportSvg {
        #[arg(long)]
        pcb: PathBuf,
        #[arg(long)]
        out: PathBuf,
        #[arg(long)]
        layers: String,
        #[arg(long)]
        mirror: bool,
    },
    /// Run the full build → route → verify → export pipeline.
    Pipeline {
        #[arg(long)]
        plan: PathBuf,
        #[arg(long)]
        parts: PathBuf,
        #[arg(long)]
        out: PathBuf,
    },
}

#[derive(Args)]
struct PartsArgs {
    #[command(subcommand)]
    command: PartsCommand,
}

#[derive(Subcommand)]
enum PartsCommand {
    Search {
        #[arg(long)]
        catalog: PathBuf,
        #[arg(long)]
        query: String,
        #[arg(long, default_value_t = 20)]
        limit: usize,
    },
    Get {
        #[arg(long)]
        catalog: PathBuf,
        #[arg(long)]
        mpn: String,
    },
    Size {
        #[arg(long)]
        catalog: PathBuf,
    },
}

fn print_json<T: serde::Serialize>(value: &T) -> Result<()> {
    println!("{}", serde_json::to_string(value)?);
    Ok(())
}

fn main() -> Result<()> {
    let cli = Cli::parse();
    match cli.command {
        Command::Paths => print_json(&serde_json::json!({
            "kicadCli": humming_engine::paths::kicad_cli().ok(),
            "kicadPython": humming_engine::paths::kicad_python().ok(),
        })),
        Command::Version => {
            let version = KicadEngine::new().version()?;
            print_json(&serde_json::json!({ "version": version }))
        }
        Command::Drc { pcb } => {
            let result = KicadEngine::new().drc(&pcb)?;
            print_json(&result)
        }
        Command::ExportGerbers { pcb, out } => {
            let result = KicadEngine::new().export_gerbers(&pcb, &out)?;
            print_json(&result)
        }
        Command::ExportPos { pcb, out } => {
            let result = KicadEngine::new().export_pos(&pcb, &out)?;
            print_json(&result)
        }
        Command::ExportDrill { pcb, out } => {
            let result = KicadEngine::new().export_drill(&pcb, &out)?;
            print_json(&result)
        }
        Command::Route { pcb, out } => {
            let result = Autorouter::new().route(&pcb, &out)?;
            print_json(&result)
        }
        Command::Parts(args) => match args.command {
            PartsCommand::Search {
                catalog,
                query,
                limit,
            } => {
                let catalog = PartsCatalog::from_file(&catalog)?;
                print_json(&catalog.search(&query, limit))
            }
            PartsCommand::Get { catalog, mpn } => {
                let catalog = PartsCatalog::from_file(&catalog)?;
                print_json(&catalog.get_by_mpn(&mpn))
            }
            PartsCommand::Size { catalog } => {
                let catalog = PartsCatalog::from_file(&catalog)?;
                print_json(&catalog.size())
            }
        },
        Command::Build { plan, out } => {
            let result = BoardBuilder::new().build(&plan, &out)?;
            print_json(&result)
        }
        Command::Schematic { plan, out } => {
            let result = SchematicBuilder::new().build(&plan, &out)?;
            print_json(&result)
        }
        Command::SchematicErc { schematic } => {
            let result = SchematicBuilder::new().erc(&schematic)?;
            print_json(&result)
        }
        Command::SchematicExportPdf { schematic, out } => {
            let result = SchematicBuilder::new().export_pdf(&schematic, &out)?;
            print_json(&result)
        }
        Command::SchematicExportSvg { schematic, out } => {
            let result = SchematicBuilder::new().export_svg(&schematic, &out)?;
            print_json(&result)
        }
        Command::PcbExportSvg { pcb, out, layers, mirror } => {
            let result = KicadEngine::new().export_pcb_svg(&pcb, &out, &layers, mirror)?;
            print_json(&result)
        }
        Command::Pipeline { plan, parts, out } => {
            let result = DesignPipeline::new().run(&plan, &parts, &out)?;
            print_json(&result)
        }
    }
}
