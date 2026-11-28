use crate::coord::{Point, Rect, Segment};
use humming_router_types::Nm;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Circle {
    pub center: Point,
    pub radius: Nm,
}

impl Circle {
    pub const fn new(center: Point, radius: Nm) -> Self {
        Self { center, radius }
    }

    pub fn bounds(self) -> Rect {
        Rect::from_min_max(
            Point::new(
                Nm::from_nm(self.center.x.as_i64().saturating_sub(self.radius.as_i64())),
                Nm::from_nm(self.center.y.as_i64().saturating_sub(self.radius.as_i64())),
            ),
            Point::new(
                Nm::from_nm(self.center.x.as_i64().saturating_add(self.radius.as_i64())),
                Nm::from_nm(self.center.y.as_i64().saturating_add(self.radius.as_i64())),
            ),
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Polygon {
    pub vertices: Vec<Point>,
}

impl Polygon {
    pub fn new(vertices: Vec<Point>) -> Self {
        Self { vertices }
    }

    pub fn edges(&self) -> impl Iterator<Item = Segment> + '_ {
        self.vertices
            .iter()
            .copied()
            .zip(self.vertices.iter().copied().cycle().skip(1))
            .map(|(start, end)| Segment::new(start, end))
    }

    pub fn bounds(&self) -> Rect {
        let mut points = self.vertices.iter().copied();
        let first = points.next().unwrap_or(Point::ZERO);
        let mut min = first;
        let mut max = first;
        for point in points {
            min.x = Nm::from_nm(min.x.as_i64().min(point.x.as_i64()));
            min.y = Nm::from_nm(min.y.as_i64().min(point.y.as_i64()));
            max.x = Nm::from_nm(max.x.as_i64().max(point.x.as_i64()));
            max.y = Nm::from_nm(max.y.as_i64().max(point.y.as_i64()));
        }
        Rect::from_min_max(min, max)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum Shape {
    Circle(Circle),
    Rect(Rect),
    Polygon(Polygon),
    Segment(Segment),
}

impl Shape {
    pub fn bounds(&self) -> Rect {
        match self {
            Self::Circle(circle) => circle.bounds(),
            Self::Rect(rect) => *rect,
            Self::Polygon(polygon) => polygon.bounds(),
            Self::Segment(segment) => segment.bounds(),
        }
    }
}
