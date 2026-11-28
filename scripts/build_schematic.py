"""Generate a KiCad schematic from a component/net plan."""
import json
import math
import sys
import tempfile
from pathlib import Path

import kicad_sch_api as ksa


def q(value: str) -> str:
    return json.dumps(value)


def pin_layout(count: int):
    left = math.ceil(count / 2)
    right = count - left
    return left, right


def y_positions(count: int):
    return [(i - (count - 1) / 2) * 2.54 for i in range(count)]


def symbol_definition(comp):
    ref = comp["ref"]
    pads = comp["pads"]
    left_count, right_count = pin_layout(len(pads))
    height = max(6.0, max(left_count, right_count) * 2.54 + 2.54)
    prefix = "".join(ch for ch in ref if ch.isalpha()) or "U"
    lines = [
        f'\t(symbol {q(ref)}',
        '\t\t(property "Reference" ' + q(prefix) + ' (at 0 5 0) (effects (font (size 1.27 1.27))))',
        '\t\t(property "Value" ' + q(ref) + ' (at 0 -5 0) (effects (font (size 1.27 1.27))))',
        '\t\t(property "Footprint" "" (at 0 0 0) (effects (font (size 1.27 1.27)) (hide yes)))',
        '\t\t(property "Datasheet" "" (at 0 0 0) (effects (font (size 1.27 1.27)) (hide yes)))',
        '\t\t(property "Description" ' + q(comp["value"]) + ' (at 0 0 0) (effects (font (size 1.27 1.27)) (hide yes)))',
        '\t\t(exclude_from_sim no) (in_bom yes) (on_board yes)',
        f'\t\t(symbol {q(ref + "_0_1")}',
        f'\t\t\t(rectangle (start -2.54 {-height / 2:.3f}) (end 2.54 {height / 2:.3f})',
        '\t\t\t\t(stroke (width 0.254) (type default)) (fill (type none)))',
        f'\t\t)',
        f'\t\t(symbol {q(ref + "_1_1")}',
    ]
    for side, count, x, rotation in (
        ("left", left_count, -5.08, 0),
        ("right", right_count, 5.08, 180),
    ):
        start = 0 if side == "left" else left_count
        for offset, y in enumerate(y_positions(count)):
            pad = pads[start + offset]
            name = pad["net"] if pad["net"] != "NC" else "NC"
            lines.extend(
                [
                    f'\t\t\t(pin passive line (at {x:.3f} {y:.3f} {rotation}) (length 2.54)',
                    f'\t\t\t\t(name {q(name)} (effects (font (size 1.27 1.27))))',
                    f'\t\t\t\t(number {q(str(pad["number"]))} (effects (font (size 1.27 1.27)))))',
                ]
            )
    lines.extend(["\t\t)", "\t\t(embedded_fonts no)", "\t)"])
    return "\n".join(lines)


def main():
    plan = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    out = Path(sys.argv[2])
    out.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="humming-symbols-") as temp:
        lib = Path(temp) / "Humming.kicad_sym"
        body = "\n".join(symbol_definition(comp) for comp in plan["components"])
        lib.write_text(
            "(kicad_symbol_lib\n"
            "  (version 20231120)\n"
            '  (generator "humming")\n'
            '  (generator_version "0.1")\n'
            + body
            + "\n  (embedded_fonts no)\n)\n",
            encoding="utf-8",
        )

        sch = ksa.create_schematic(plan["name"])
        if not sch.library.add_library_path(lib):
            raise SystemExit("failed to load generated symbol library")

        label_count = 0
        wire_count = 0
        no_connect_count = 0
        for index, comp in enumerate(plan["components"]):
            col = index % 5
            row = index // 5
            position = (30 + col * 45, 30 + row * 40)
            sch.components.add(
                f'Humming:{comp["ref"]}',
                comp["ref"],
                comp["value"],
                position=position,
                footprint=comp["footprint"],
                rotation=comp.get("rotation", 0),
            )

        net_pins = {}
        for comp in plan["components"]:
            for pad in comp["pads"]:
                if pad["net"] == "NC":
                    pos = sch.get_component_pin_position(comp["ref"], str(pad["number"]))
                    sch.no_connects.add((pos.x, pos.y))
                    no_connect_count += 1
                else:
                    net_pins.setdefault(pad["net"], []).append((comp["ref"], str(pad["number"])))

        for net, pins in net_pins.items():
            if len(pins) == 2:
                sch.add_wire_between_pins(pins[0][0], pins[0][1], pins[1][0], pins[1][1])
                wire_count += 1
            else:
                for ref, number in pins:
                    sch.add_label(net, pin=(ref, number))
                    label_count += 1

        sch.save(out)

    print(
        json.dumps(
            {
                "components": len(plan["components"]),
                "nets": len(plan["nets"]),
                "labels": label_count,
                "wires": wire_count,
                "noConnects": no_connect_count,
                "schematicPath": str(out),
            }
        )
    )


if __name__ == "__main__":
    main()
