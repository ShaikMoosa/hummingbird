use crate::units::Nm;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct LayerId(pub u16);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct PadId(pub u64);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct NetId(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct NetClassId(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct ConnectionId(pub u64);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct CopperItemId(pub u64);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Units {
    Nanometre,
    Micrometre,
    Millimetre,
    Inch,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum LayerKind {
    Signal,
    Power,
    Mixed,
    NonSignal,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Layer {
    pub id: LayerId,
    pub name: String,
    pub kind: LayerKind,
    pub index: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Position {
    pub x: Nm,
    pub y: Nm,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Size {
    pub width: Nm,
    pub height: Nm,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum PadShape {
    Circle,
    Rect,
    Oval,
    RoundedRect,
    Polygon,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum PadAttribute {
    Smd,
    ThroughHole,
    Connect,
    NoConnect,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pad {
    pub id: PadId,
    pub number: String,
    pub net: Option<NetId>,
    pub position: Position,
    pub size: Size,
    pub shape: PadShape,
    pub rotation_millideg: i32,
    pub drill: Option<Nm>,
    pub attribute: PadAttribute,
    pub layers: Vec<LayerId>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OutlineSegment {
    pub start: Position,
    pub end: Position,
    pub arc_angle_millideg: Option<i32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BoardOutline {
    pub segments: Vec<OutlineSegment>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum BoardSide {
    Front,
    Back,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ComponentPlacement {
    pub reference: String,
    pub image: String,
    pub position: Position,
    pub rotation_millideg: i32,
    pub side: BoardSide,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Net {
    pub id: NetId,
    pub name: String,
    pub pads: Vec<PadId>,
    pub class: Option<NetClassId>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct RuleWidth {
    pub minimum: Nm,
    pub preferred: Nm,
    pub maximum: Option<Nm>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct RuleClearance {
    pub minimum: Nm,
    pub preferred: Nm,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NetClass {
    pub id: NetClassId,
    pub name: String,
    pub nets: Vec<NetId>,
    pub width: RuleWidth,
    pub clearance: RuleClearance,
    pub via: Option<ViaStackId>,
    pub attributes: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct ViaStackId(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub enum ViaKind {
    #[default]
    Through,
    BlindBuried,
    Microvia,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ViaStack {
    pub id: ViaStackId,
    pub name: String,
    pub diameter: Nm,
    pub drill: Nm,
    pub span: Vec<LayerId>,
    #[serde(default)]
    pub kind: ViaKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Keepout {
    pub id: CopperItemId,
    pub layers: Vec<LayerId>,
    pub segments: Vec<OutlineSegment>,
    pub allow_tracks: bool,
    pub allow_vias: bool,
    pub allow_copper_pour: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Zone {
    pub id: CopperItemId,
    pub net: Option<NetId>,
    pub layers: Vec<LayerId>,
    pub segments: Vec<OutlineSegment>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlaneRule {
    pub zone: CopperItemId,
    pub connect: bool,
    pub clearance: Nm,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MicroviaRule {
    pub stack: ViaStackId,
    pub from: LayerId,
    pub to: LayerId,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Track {
    pub id: CopperItemId,
    pub net: NetId,
    pub layer: LayerId,
    pub start: Position,
    pub end: Position,
    pub width: Nm,
    pub fixed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Via {
    pub id: CopperItemId,
    pub net: NetId,
    pub position: Position,
    pub stack: ViaStackId,
    pub fixed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum CopperItem {
    Track(Track),
    Via(Via),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum RouteItem {
    Track(Track),
    Via(Via),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoutingBoard {
    pub units: Units,
    pub layers: Vec<Layer>,
    pub outline: BoardOutline,
    pub placements: Vec<ComponentPlacement>,
    pub pads: Vec<Pad>,
    pub nets: Vec<Net>,
    pub classes: Vec<NetClass>,
    pub vias: Vec<ViaStack>,
    pub keepouts: Vec<Keepout>,
    pub zones: Vec<Zone>,
    pub plane_rules: Vec<PlaneRule>,
    pub microvia_rules: Vec<MicroviaRule>,
    pub fixed_copper: Vec<CopperItem>,
    pub existing_routes: Vec<RouteItem>,
}
