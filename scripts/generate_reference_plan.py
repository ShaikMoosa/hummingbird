"""Generate the reference ATtiny85 board plan (19 components, 17 nets)."""
import json
from pathlib import Path

components = []
nets = set()


def smd(ref, value, fp, x, y, rotation, pads):
    c = {"ref": ref, "value": value, "footprint": fp, "x": x, "y": y,
         "rotation": rotation, "type": "smd", "pads": []}
    for num, dx, dy, w, h, net in pads:
        c["pads"].append({"number": num, "x": dx, "y": dy, "w": w, "h": h,
                          "shape": "rect", "net": net})
        nets.add(net)
    components.append(c)


def tht(ref, value, fp, x, y, rotation, pads):
    c = {"ref": ref, "value": value, "footprint": fp, "x": x, "y": y,
         "rotation": rotation, "type": "pth", "pads": []}
    for num, dx, dy, w, h, drill, net in pads:
        c["pads"].append({"number": num, "x": dx, "y": dy, "w": w, "h": h,
                          "drill": drill, "shape": "circle", "net": net})
        nets.add(net)
    components.append(c)


# ATtiny85 SOIC-8
left = [("1", 0, 2.0, "RESET"), ("2", 0, 0.75, "LED_MCU"),
        ("3", 0, -0.5, "MISO"), ("4", 0, -1.75, "GND")]
right = [("8", 5.0, -1.75, "BUTTON_N"), ("7", 5.0, -0.5, "SCK"),
         ("6", 5.0, 0.75, "MOSI"), ("5", 5.0, 2.0, "VCC")]
smd("U1", "ATtiny85-20SU", "Package_SO:SOIC-8_5.3x5.3mm_P1.27mm", 20, 10, 0,
    [(n, dx, dy, 1.2, 0.5, net) for n, dx, dy, net in left + right])

# WS2812B PLCC-4
for i, x in enumerate([13, 19, 25, 31], start=1):
    din = "LED_MCU" if i == 1 else f"LED_{i-1}_TO_{i}"
    dout = f"LED_{i}_TO_{i+1}" if i < 4 else "NC"
    smd(f"D{i}", "WS2812B-B/T", "LED_SMD:LED_PLCC5050P4N", x, 5.5, 0,
        [("1", -0.9, -0.9, 1.2, 0.8, "VCC"),
         ("2", 0.9, -0.9, 1.2, 0.8, dout),
         ("3", 0.9, 0.9, 1.2, 0.8, "GND"),
         ("4", -0.9, 0.9, 1.2, 0.8, din)])

# USB-C receptacle (6-pin abstraction), 1.4mm pitch, 1.0mm pads
tht("J1", "USB-C", "Connector_USB:USB_C_Receptacle_HRO_TYPE-C-31-M-12", 3, 10, 0,
    [(str(i), 0, (i - 3.5) * 1.4, 1.0, 1.0, 0.6, net)
     for i, net in enumerate(["VBUS", "GND", "D_PLUS", "D_MINUS", "CC1", "CC2"], start=1)])

# ISP header
tht("J2", "AVR ISP", "Connector_PinHeader_2.54mm:PinHeader_2x03_P2.54mm_Vertical", 32, 16, 0,
    [("1", 0, 0, 1.6, 1.6, 0.9, "MISO"),
     ("2", 0, 2.54, 1.6, 1.6, 0.9, "VCC"),
     ("3", 2.54, 0, 1.6, 1.6, 0.9, "SCK"),
     ("4", 2.54, 2.54, 1.6, 1.6, 0.9, "MOSI"),
     ("5", 5.08, 0, 1.6, 1.6, 0.9, "RESET"),
     ("6", 5.08, 2.54, 1.6, 1.6, 0.9, "GND")])

# Button
tht("SW1", "Push button", "Button_Switch_THT:SW_Push_1P1T_XKB_TS-1187A", 10, 16, 0,
    [("1", 0, 0, 1.6, 1.6, 0.9, "BUTTON_N"),
     ("2", 3.0, 0, 1.6, 1.6, 0.9, "GND")])

# Resistors (0603)
for ref, x, y, val, net1, net2 in [
    ("R1", 6, 6, "5.1k", "CC1", "GND"), ("R2", 6, 8, "5.1k", "CC2", "GND"),
    ("R3", 14, 12, "10k", "RESET", "VBUS"), ("R4", 17, 7.5, "330R", "LED_MCU", "LED_DATA"),
    ("R5", 10, 13.5, "10k", "BUTTON_N", "VBUS")]:
    smd(ref, val, "Resistor_SMD:R_0603_1608Metric", x, y, 0,
        [("1", -0.7, 0, 0.8, 0.5, net1), ("2", 0.7, 0, 0.8, 0.5, net2)])

# Decoupling capacitors
for i, (x, y) in enumerate([(21, 13), (25, 13), (29, 13), (22, 7), (16, 13)], start=1):
    smd(f"C{i}", "100nF", "Capacitor_SMD:C_0603_1608Metric", x, y, 0,
        [("1", -0.7, 0, 0.8, 0.5, "VCC"), ("2", 0.7, 0, 0.8, 0.5, "GND")])
smd("C6", "10uF", "Capacitor_SMD:C_0805_2012Metric", 7, 10, 0,
    [("1", -0.85, 0, 1.0, 0.7, "VBUS"), ("2", 0.85, 0, 1.0, 0.7, "GND")])

nets.discard("NC")
plan = {"name": "ATtiny85 USB-C RGB LED Bar",
        "board": {"width": 40, "height": 20, "layers": 2},
        "nets": sorted(nets), "components": components}
out = Path(__file__).resolve().parent.parent / "fixtures" / "reference-plan.json"
out.write_text(json.dumps(plan, indent=2), encoding="utf-8")
print(f"wrote {out} ({len(components)} components, {len(nets)} nets)")
