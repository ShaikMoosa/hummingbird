use crate::board::{ConnectionId, CopperItemId, NetId, RouteItem};
use crate::units::Nm;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Info,
    Warning,
    Error,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ViolationKind {
    Short,
    Clearance,
    EdgeClearance,
    Unconnected,
    MaskBridge,
    RuleViolation,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Violation {
    pub kind: ViolationKind,
    pub severity: Severity,
    pub item: Option<CopperItemId>,
    pub net: Option<NetId>,
    pub description: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoutingMetrics {
    pub connections: u64,
    pub routed: u64,
    pub unrouted: u64,
    #[serde(rename = "routedPercentage")]
    pub routed_percentage: u64,
    pub passes: u32,
    pub ripups: u64,
    #[serde(rename = "traceLength")]
    pub trace_length: Nm,
    pub vias: u64,
    pub bends: u64,
    #[serde(rename = "wallMs")]
    pub wall_ms: u64,
    /// Process CPU time, peak heap and allocation count are `None` (`null` in JSON) until something
    /// measures them; the router itself does not. `humming-router bench` measures and reports its own.
    #[serde(rename = "cpuMs")]
    pub cpu_ms: Option<u64>,
    #[serde(rename = "peakMemoryBytes")]
    pub peak_memory_bytes: Option<u64>,
    pub allocations: Option<u64>,
}

impl Default for RoutingMetrics {
    fn default() -> Self {
        Self {
            connections: 0,
            routed: 0,
            unrouted: 0,
            routed_percentage: 100,
            passes: 0,
            ripups: 0,
            trace_length: Nm::ZERO,
            vias: 0,
            bends: 0,
            wall_ms: 0,
            cpu_ms: None,
            peak_memory_bytes: None,
            allocations: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Reproducibility {
    #[serde(rename = "inputHash")]
    pub input_hash: String,
    #[serde(rename = "configHash")]
    pub config_hash: String,
    #[serde(rename = "engineVersion")]
    pub engine_version: String,
    pub seed: u64,
    #[serde(rename = "outputHash")]
    pub output_hash: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoutingResult {
    pub routes: Vec<RouteItem>,
    pub unrouted: Vec<ConnectionId>,
    pub violations: Vec<Violation>,
    pub metrics: RoutingMetrics,
    pub reproducibility: Reproducibility,
}
