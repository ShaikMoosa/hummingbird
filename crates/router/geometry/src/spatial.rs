use crate::coord::Rect;
use rstar::{RTree, RTreeObject, AABB};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IndexedItem {
    pub id: u64,
    pub bounds: Rect,
}

fn lower_envelope(value: i64) -> f64 {
    let converted = value as f64;
    if (converted as i128) > value as i128 {
        converted.next_down()
    } else {
        converted
    }
}

fn upper_envelope(value: i64) -> f64 {
    let converted = value as f64;
    if (converted as i128) < value as i128 {
        converted.next_up()
    } else {
        converted
    }
}

#[cfg(test)]
mod tests {
    use super::{lower_envelope, upper_envelope};

    #[test]
    fn envelopes_round_outward_beyond_float_integer_precision() {
        for value in [(1_i64 << 53) + 1, (1_i64 << 53) - 1, i64::MAX, i64::MIN] {
            assert!(lower_envelope(value) as i128 <= value as i128);
            assert!(upper_envelope(value) as i128 >= value as i128);
        }
    }
}

impl RTreeObject for IndexedItem {
    type Envelope = AABB<[f64; 2]>;

    fn envelope(&self) -> Self::Envelope {
        AABB::from_corners(
            [
                lower_envelope(self.bounds.min.x.as_i64()),
                lower_envelope(self.bounds.min.y.as_i64()),
            ],
            [
                upper_envelope(self.bounds.max.x.as_i64()),
                upper_envelope(self.bounds.max.y.as_i64()),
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
        let mut ids = Vec::new();
        self.query_rect_into(bounds, &mut ids);
        ids
    }

    pub fn query_rect_into(&self, bounds: Rect, ids: &mut Vec<u64>) {
        ids.clear();
        let envelope = AABB::from_corners(
            [
                lower_envelope(bounds.min.x.as_i64()),
                lower_envelope(bounds.min.y.as_i64()),
            ],
            [
                upper_envelope(bounds.max.x.as_i64()),
                upper_envelope(bounds.max.y.as_i64()),
            ],
        );
        ids.extend(
            self.tree
                .locate_in_envelope_intersecting(&envelope)
                .map(|item| item.id),
        );
        ids.sort_unstable();
    }
}
