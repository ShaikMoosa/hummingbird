"""Build a KiCad board from a component/net plan.

Usage (run with KiCad's bundled python.exe):
  python build_board.py <plan.json> <empty-board.kicad_pcb> <out.kicad_pcb>
"""
import json
import math
import os
import sys
import tempfile
import pcbnew

DEBUG = bool(os.environ.get("HUM_DEBUG"))


def debug(msg):
    if DEBUG:
        print(msg, file=sys.stderr, flush=True)


def layer_set(kind: str) -> pcbnew.LSET:
    ls = pcbnew.LSET()
    layers = (
        (pcbnew.F_Cu, pcbnew.F_Paste, pcbnew.F_Mask)
        if kind == "smd"
        else (pcbnew.F_Cu, pcbnew.B_Cu, pcbnew.F_Mask, pcbnew.B_Mask)
    )
    for layer in layers:
        ls.AddLayer(layer)
    return ls


def build(plan_path: str, template: str, out: str) -> None:
    plan = json.load(open(plan_path, encoding="utf-8"))
    board = pcbnew.LoadBoard(template)
    debug("template loaded")

    nets = {}
    for name in plan["nets"]:
        net = pcbnew.NETINFO_ITEM(board, name)
        board.Add(net)
        nets[name] = net
    debug(f"nets created: {len(nets)}")

    for comp in plan["components"]:
        debug(f"component {comp['ref']}")
        fp = pcbnew.FOOTPRINT(board)
        fp.SetReference(comp["ref"])
        fp.SetValue(comp["value"])
        fp.SetFPID(pcbnew.LIB_ID("humming", comp["footprint"].split(":")[-1]))
        fp.SetPosition(pcbnew.VECTOR2I(pcbnew.FromMM(comp["x"]), pcbnew.FromMM(comp["y"])))
        fp.SetOrientationDegrees(comp.get("rotation", 0))
        fp.SetLayer(pcbnew.F_Cu)
        board.Add(fp)

        angle = math.radians(comp.get("rotation", 0))
        cos_a, sin_a = math.cos(angle), math.sin(angle)
        for spec in comp["pads"]:
            dx, dy = spec["x"], spec["y"]
            rx = dx * cos_a - dy * sin_a
            ry = dx * sin_a + dy * cos_a
            pad = pcbnew.PAD(fp)
            pad.SetNumber(str(spec["number"]))
            pad.SetAttribute(pcbnew.PAD_ATTRIB_SMD if comp["type"] == "smd" else pcbnew.PAD_ATTRIB_PTH)
            pad.SetShape(pcbnew.PAD_SHAPE_RECT if spec["shape"] == "rect" else pcbnew.PAD_SHAPE_CIRCLE)
            pad.SetSize(pcbnew.VECTOR2I(pcbnew.FromMM(spec["w"]), pcbnew.FromMM(spec["h"])))
            if spec.get("drill"):
                pad.SetDrillSize(pcbnew.VECTOR2I(pcbnew.FromMM(spec["drill"]), pcbnew.FromMM(spec["drill"])))
            pad.SetPosition(
                pcbnew.VECTOR2I(
                    pcbnew.FromMM(comp["x"] + rx),
                    pcbnew.FromMM(comp["y"] + ry),
                )
            )
            pad.SetLayerSet(layer_set(comp["type"]))
            if spec["net"] != "NC":
                pad.SetNet(nets[spec["net"]])
            fp.Add(pad)

    debug(f"saving {out}")
    board.Save(out)
    debug("saved")
    pad_counts = {}
    for comp in plan["components"]:
        for pad in comp["pads"]:
            if pad["net"] != "NC":
                pad_counts[pad["net"]] = pad_counts.get(pad["net"], 0) + 1
    unrouted_nets = sum(1 for count in pad_counts.values() if count > 1)
    print(json.dumps({"components": len(plan["components"]), "nets": len(plan["nets"]), "unconnected": unrouted_nets}))


def main() -> None:
    # KiCad creates project sidecars beside the board it loads, even before saving an output.
    with tempfile.TemporaryDirectory(prefix="humming-template-") as directory:
        template = os.path.join(directory, "template.kicad_pcb")
        with open(sys.argv[2], "rb") as source, open(template, "wb") as target:
            target.write(source.read())
        build(sys.argv[1], template, sys.argv[3])


if __name__ == "__main__":
    main()