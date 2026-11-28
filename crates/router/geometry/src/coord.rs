use humming_router_types::Nm;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct Point {
    pub x: Nm,
    pub y: Nm,
}

impl Point {
    pub const ZERO: Self = Self {
        x: Nm::ZERO,
        y: Nm::ZERO,
    };

    pub const fn new(x: Nm, y: Nm) -> Self {
        Self { x, y }
    }

    pub fn squared_distance(self, other: Self) -> i128 {
        let dx = self.x.as_i64() as i128 - other.x.as_i64() as i128;
        let dy = self.y.as_i64() as i128 - other.y.as_i64() as i128;
        dx * dx + dy * dy
    }

    pub fn manhattan_distance(self, other: Self) -> i128 {
        let dx = self.x.as_i64() as i128 - other.x.as_i64() as i128;
        let dy = self.y.as_i64() as i128 - other.y.as_i64() as i128;
        dx.abs() + dy.abs()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Segment {
    pub start: Point,
    pub end: Point,
}

impl Segment {
    pub const fn new(start: Point, end: Point) -> Self {
        Self { start, end }
    }

    pub fn bounds(self) -> Rect {
        Rect::new(self.start, self.end)
    }

    pub fn length_squared(self) -> i128 {
        self.start.squared_distance(self.end)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rect {
    pub min: Point,
    pub max: Point,
}

impl Rect {
    pub fn new(a: Point, b: Point) -> Self {
        Self {
            min: Point::new(
                Nm::from_nm(a.x.as_i64().min(b.x.as_i64())),
                Nm::from_nm(a.y.as_i64().min(b.y.as_i64())),
            ),
            max: Point::new(
                Nm::from_nm(a.x.as_i64().max(b.x.as_i64())),
                Nm::from_nm(a.y.as_i64().max(b.y.as_i64())),
            ),
        }
    }

    pub const fn from_min_max(min: Point, max: Point) -> Self {
        Self { min, max }
    }

    pub fn contains(self, point: Point) -> bool {
        point.x >= self.min.x
            && point.x <= self.max.x
            && point.y >= self.min.y
            && point.y <= self.max.y
    }

    pub fn intersects(self, other: Self) -> bool {
        self.min.x <= other.max.x
            && self.max.x >= other.min.x
            && self.min.y <= other.max.y
            && self.max.y >= other.min.y
    }

    pub fn expanded(self, amount: Nm) -> Self {
        Self::from_min_max(
            Point::new(
                Nm::from_nm(self.min.x.as_i64().saturating_sub(amount.as_i64())),
                Nm::from_nm(self.min.y.as_i64().saturating_sub(amount.as_i64())),
            ),
            Point::new(
                Nm::from_nm(self.max.x.as_i64().saturating_add(amount.as_i64())),
                Nm::from_nm(self.max.y.as_i64().saturating_add(amount.as_i64())),
            ),
        )
    }
}

pub(crate) fn orientation(a: Point, b: Point, c: Point) -> i128 {
    let abx = b.x.as_i64() as i128 - a.x.as_i64() as i128;
    let aby = b.y.as_i64() as i128 - a.y.as_i64() as i128;
    let acx = c.x.as_i64() as i128 - a.x.as_i64() as i128;
    let acy = c.y.as_i64() as i128 - a.y.as_i64() as i128;
    abx * acy - aby * acx
}

pub(crate) fn point_on_segment(point: Point, segment: Segment) -> bool {
    if orientation(segment.start, segment.end, point) != 0 {
        return false;
    }
    point.x >= segment.bounds().min.x
        && point.x <= segment.bounds().max.x
        && point.y >= segment.bounds().min.y
        && point.y <= segment.bounds().max.y
}

pub(crate) fn segments_intersect(a: Segment, b: Segment) -> bool {
    let o1 = orientation(a.start, a.end, b.start);
    let o2 = orientation(a.start, a.end, b.end);
    let o3 = orientation(b.start, b.end, a.start);
    let o4 = orientation(b.start, b.end, a.end);

    if (o1 > 0 && o2 < 0 || o1 < 0 && o2 > 0) && (o3 > 0 && o4 < 0 || o3 < 0 && o4 > 0) {
        return true;
    }
    (o1 == 0 && point_on_segment(b.start, a))
        || (o2 == 0 && point_on_segment(b.end, a))
        || (o3 == 0 && point_on_segment(a.start, b))
        || (o4 == 0 && point_on_segment(a.end, b))
}
