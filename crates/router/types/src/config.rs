use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum StopPolicy {
    CompleteOrBudget,
    BestEffort,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct RipupBudget {
    pub initial: u32,
    pub per_pass: u32,
    pub maximum: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct OptimizerConfig {
    pub enabled: bool,
    pub max_passes: u32,
}

impl Default for OptimizerConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            max_passes: 2,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RouterConfig {
    pub passes: u32,
    pub ripup_budget: RipupBudget,
    pub optimization: OptimizerConfig,
    pub stop_policy: StopPolicy,
}
// There is no `seed`: the router uses no randomness, so a seed would change nothing while still being hashed
// into `configHash` as if it did.

impl Default for RouterConfig {
    fn default() -> Self {
        Self {
            passes: 3,
            ripup_budget: RipupBudget {
                initial: 4,
                per_pass: 4,
                maximum: 16,
            },
            optimization: OptimizerConfig {
                enabled: true,
                max_passes: 2,
            },
            stop_policy: StopPolicy::CompleteOrBudget,
        }
    }
}
