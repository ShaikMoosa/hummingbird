"""KiCad DSN/SES bridge for the native Rust router."""
import sys

from specctra import export_dsn, import_ses


def main() -> None:
    if len(sys.argv) < 2:
        raise SystemExit("usage: router_bridge.py export-dsn|import-ses ...")
    mode = sys.argv[1]
    if mode == "export-dsn" and len(sys.argv) == 4:
        export_dsn(sys.argv[2], sys.argv[3])
    elif mode == "import-ses" and len(sys.argv) == 5:
        import_ses(sys.argv[2], sys.argv[3], sys.argv[4])
    else:
        raise SystemExit("invalid router bridge arguments")


if __name__ == "__main__":
    main()
