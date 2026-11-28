use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Part {
    pub mpn: String,
    #[serde(rename = "lcscId")]
    pub lcsc_id: String,
    pub description: String,
    pub category: String,
    pub footprint: String,
    pub value: String,
    pub stock: u64,
    #[serde(rename = "priceUsd")]
    pub price_usd: f64,
}

pub struct PartsCatalog {
    parts: Vec<Part>,
}

impl PartsCatalog {
    pub fn from_file(path: &Path) -> Result<Self> {
        let text = std::fs::read_to_string(path)
            .with_context(|| format!("failed to read parts catalog {}", path.display()))?;
        let parts: Vec<Part> = serde_json::from_str(&text)
            .with_context(|| format!("failed to parse parts catalog {}", path.display()))?;
        Ok(Self { parts })
    }

    pub fn size(&self) -> usize {
        self.parts.len()
    }

    pub fn search(&self, query: &str, limit: usize) -> Vec<Part> {
        let q = query.trim().to_lowercase();
        if q.is_empty() {
            return Vec::new();
        }
        self.parts
            .iter()
            .filter(|p| {
                [
                    p.mpn.as_str(),
                    p.description.as_str(),
                    p.value.as_str(),
                    p.lcsc_id.as_str(),
                    p.category.as_str(),
                ]
                .iter()
                .any(|field| field.to_lowercase().contains(&q))
            })
            .take(limit)
            .cloned()
            .collect()
    }

    pub fn get_by_mpn(&self, mpn: &str) -> Option<Part> {
        self.parts
            .iter()
            .find(|p| p.mpn.eq_ignore_ascii_case(mpn))
            .cloned()
    }
}
