use crate::coord::Rect;
use rstar::{RTree, RTreeObject, AABB};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IndexedItem {
    pub id: u64,
    pub bounds: Rect,
}

impl RTreeObject for IndexedItem {
    type Envelope = AABB<[f64; 2]>;

    fn envelope(&self) -> Self::Envelope {
        AABB::from_corners(
            [
                self.bounds.min.x.as_i64() as f64,
                self.bounds.min.y.as_i64() as f64,
            ],
            [
                self.bounds.max.x.as_i64() as f64,
                self.bounds.max.y.as_i64() as f64,
            ],
        )
    }
}

#[derive(Debug, Default)]
pub struct SpatialIndex {
    tree: RTree<IndexedItem>,
}

impl SpatialIndex {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn insert(&mut self, id: u64, bounds: Rect) {
        self.tree.insert(IndexedItem { id, bounds });
    }

    pub fn query_rect(&self, bounds: Rect) -> Vec<u64> {
        let envelope = AABB::from_corners(
            [bounds.min.x.as_i64() as f64, bounds.min.y.as_i64() as f64],
            [bounds.max.x.as_i64() as f64, bounds.max.y.as_i64() as f64],
        );
        let mut ids = self
            .tree
            .locate_in_envelope_intersecting(&envelope)
            .map(|item| item.id)
            .collect::<Vec<_>>();
        ids.sort_unstable();
        ids
    }
}
