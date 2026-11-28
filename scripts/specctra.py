"""Specctra bridge for KiCad's pcbnew Python API.

Usage (run with KiCad's bundled python.exe so pcbnew is importable):
  python specctra.py export-dsn <board.kicad_pcb> <out.dsn>
  python specctra.py import-ses <board.kicad_pcb> <in.ses> <out.kicad_pcb>
"""
import sys
import pcbnew


def export_dsn(board_path: str, dsn_path: str) -> None:
    board = pcbnew.LoadBoard(board_path)
    ok = pcbnew.ExportSpecctraDSN(board, dsn_path)
    if not ok:
        raise SystemExit("ExportSpecctraDSN failed")


def import_ses(board_path: str, ses_path: str, out_path: str) -> None:
    board = pcbnew.LoadBoard(board_path)
    ok = pcbnew.ImportSpecctraSES(board, ses_path)
    if not ok:
        raise SystemExit("ImportSpecctraSES failed")
    board.Save(out_path)


def main() -> None:
    mode = sys.argv[1]
    if mode == "export-dsn":
        export_dsn(sys.argv[2], sys.argv[3])
    elif mode == "import-ses":
        import_ses(sys.argv[2], sys.argv[3], sys.argv[4])
    else:
        raise SystemExit(f"unknown mode: {mode}")


if __name__ == "__main__":
    main()