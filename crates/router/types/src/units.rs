use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Nm(pub i64);

pub const DEFAULT_EDGE_CLEARANCE: Nm = Nm::from_nm(500_000);

impl Nm {
    pub const ZERO: Self = Self(0);

    pub const fn from_nm(value: i64) -> Self {
        Self(value)
    }

    pub const fn as_i64(self) -> i64 {
        self.0
    }

    pub fn from_mm(value: f64) -> Self {
        Self((value * 1_000_000.0).round() as i64)
    }

    pub fn to_mm(self) -> f64 {
        self.0 as f64 / 1_000_000.0
    }

    pub const fn abs(self) -> Self {
        Self(self.0.abs())
    }
}
