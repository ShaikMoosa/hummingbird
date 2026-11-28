use humming_router_types::NetId;
use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum RoutingStage {
    Preflight,
    Ratsnest,
    Routing,
    Validating,
    Completed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RoutingProgress {
    pub stage: RoutingStage,
    pub pass: u32,
    pub net: Option<NetId>,
    pub routed: usize,
    pub total: usize,
    pub violations: usize,
}

pub trait RoutingCallbacks {
    fn on_stage(&mut self, stage: RoutingStage);
    fn on_progress(&mut self, progress: RoutingProgress);
    fn should_cancel(&self) -> bool;
}
