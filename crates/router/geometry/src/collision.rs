use crate::coord::{orientation, point_on_segment, segments_intersect, Point, Rect, Segment};
use crate::shape::{Circle, Polygon, Shape};
use humming_router_types::Nm;

fn polygon_contains(point: Point, polygon: &Polygon) -> bool {
    if polygon.vertices.len() < 3 {
        return false;
    }
    let mut inside = false;
    for edge in polygon.edges() {
        if point_on_segment(point, edge) {
            return true;
        }
        let start = edge.start;
        let end = edge.end;
        if (start.y > point.y) != (end.y > point.y) {
            let dy = end.y.as_i64() as i128 - start.y.as_i64() as i128;
            let numerator = (end.x.as_i64() as i128 - start.x.as_i64() as i128)
                * (point.y.as_i64() as i128 - start.y.as_i64() as i128);
            let lhs = (point.x.as_i64() as i128 - start.x.as_i64() as i128) * dy;
            if (dy > 0 && lhs < numerator) || (dy < 0 && lhs > numerator) {
                inside = !inside;
            }
        }
    }
    inside
}

pub fn point_in_shape(point: Point, shape: &Shape) -> bool {
    match shape {
        Shape::Circle(circle) => {
            point.squared_distance(circle.center) <= square(circle.radius.as_i64() as i128)
        }
        Shape::Rect(rect) => rect.contains(point),
        Shape::Polygon(polygon) => polygon_contains(point, polygon),
        Shape::Segment(segment) => point_on_segment(point, *segment),
    }
}

fn shape_edges(shape: &Shape) -> Option<Vec<Segment>> {
    match shape {
        Shape::Circle(_) => None,
        Shape::Rect(rect) => Some(vec![
            Segment::new(rect.min, Point::new(rect.max.x, rect.min.y)),
            Segment::new(Point::new(rect.max.x, rect.min.y), rect.max),
            Segment::new(rect.max, Point::new(rect.min.x, rect.max.y)),
            Segment::new(Point::new(rect.min.x, rect.max.y), rect.min),
        ]),
        Shape::Polygon(polygon) => Some(polygon.edges().collect()),
        Shape::Segment(segment) => Some(vec![*segment]),
    }
}

fn shape_vertices(shape: &Shape) -> Vec<Point> {
    match shape {
        Shape::Circle(_) => Vec::new(),
        Shape::Rect(rect) => vec![
            rect.min,
            Point::new(rect.max.x, rect.min.y),
            rect.max,
            Point::new(rect.min.x, rect.max.y),
        ],
        Shape::Polygon(polygon) => polygon.vertices.clone(),
        Shape::Segment(segment) => vec![segment.start, segment.end],
    }
}

fn segment_circle_intersects(segment: Segment, circle: Circle) -> bool {
    let vx = segment.end.x.as_i64() as i128 - segment.start.x.as_i64() as i128;
    let vy = segment.end.y.as_i64() as i128 - segment.start.y.as_i64() as i128;
    let wx = circle.center.x.as_i64() as i128 - segment.start.x.as_i64() as i128;
    let wy = circle.center.y.as_i64() as i128 - segment.start.y.as_i64() as i128;
    let length_squared = vx * vx + vy * vy;
    let projection = wx * vx + wy * vy;
    let radius_squared = square(circle.radius.as_i64() as i128);
    if length_squared == 0 {
        return segment.start.squared_distance(circle.center) <= radius_squared;
    }
    if projection <= 0 {
        return segment.start.squared_distance(circle.center) <= radius_squared;
    }
    if projection >= length_squared {
        return segment.end.squared_distance(circle.center) <= radius_squared;
    }
    let cross = vx * wy - vy * wx;
    cross * cross <= radius_squared * length_squared
}

pub fn segment_intersects_shape(segment: &Segment, shape: &Shape) -> bool {
    match shape {
        Shape::Circle(circle) => segment_circle_intersects(*segment, *circle),
        _ => {
            if point_in_shape(segment.start, shape) || point_in_shape(segment.end, shape) {
                return true;
            }
            shape_edges(shape)
                .is_some_and(|edges| edges.iter().any(|edge| segments_intersect(*segment, *edge)))
        }
    }
}

pub fn shapes_intersect(a: &Shape, b: &Shape) -> bool {
    match (a, b) {
        (Shape::Circle(a), Shape::Circle(b)) => {
            let radius = a.radius.as_i64() as i128 + b.radius.as_i64() as i128;
            a.center.squared_distance(b.center) <= square(radius)
        }
        (Shape::Circle(circle), other) | (other, Shape::Circle(circle)) => {
            point_in_shape(circle.center, other)
                || shape_edges(other).is_some_and(|edges| {
                    edges
                        .iter()
                        .any(|edge| segment_circle_intersects(*edge, *circle))
                })
        }
        _ => {
            let a_edges = shape_edges(a).unwrap_or_default();
            let b_edges = shape_edges(b).unwrap_or_default();
            a_edges.iter().any(|a_edge| {
                b_edges
                    .iter()
                    .any(|b_edge| segments_intersect(*a_edge, *b_edge))
            }) || shape_vertices(a)
                .iter()
                .any(|point| point_in_shape(*point, b))
                || shape_vertices(b)
                    .iter()
                    .any(|point| point_in_shape(*point, a))
        }
    }
}

fn square(value: i128) -> i128 {
    value * value
}

fn point_segment_clearance_ok(point: Point, segment: Segment, clearance: Nm) -> bool {
    let clearance = clearance.as_i64() as i128;
    if clearance < 0 {
        return false;
    }
    let vx = segment.end.x.as_i64() as i128 - segment.start.x.as_i64() as i128;
    let vy = segment.end.y.as_i64() as i128 - segment.start.y.as_i64() as i128;
    let wx = point.x.as_i64() as i128 - segment.start.x.as_i64() as i128;
    let wy = point.y.as_i64() as i128 - segment.start.y.as_i64() as i128;
    let length_squared = vx * vx + vy * vy;
    let projection = wx * vx + wy * vy;
    let clearance_squared = square(clearance);
    if length_squared == 0 || projection <= 0 {
        return point.squared_distance(segment.start) >= clearance_squared;
    }
    if projection >= length_squared {
        return point.squared_distance(segment.end) >= clearance_squared;
    }
    let cross = vx * wy - vy * wx;
    cross * cross >= clearance_squared * length_squared
}

fn segments_clearance_ok(a: Segment, b: Segment, clearance: Nm) -> bool {
    !segments_intersect(a, b)
        && point_segment_clearance_ok(a.start, b, clearance)
        && point_segment_clearance_ok(a.end, b, clearance)
        && point_segment_clearance_ok(b.start, a, clearance)
        && point_segment_clearance_ok(b.end, a, clearance)
}

fn rect_clearance_ok(a: Rect, b: Rect, clearance: Nm) -> bool {
    let dx = (a.min.x.as_i64() as i128 - b.max.x.as_i64() as i128)
        .max(b.min.x.as_i64() as i128 - a.max.x.as_i64() as i128)
        .max(0);
    let dy = (a.min.y.as_i64() as i128 - b.max.y.as_i64() as i128)
        .max(b.min.y.as_i64() as i128 - a.max.y.as_i64() as i128)
        .max(0);
    dx * dx + dy * dy >= square(clearance.as_i64() as i128)
}

fn circle_shape_clearance_ok(circle: Circle, other: &Shape, clearance: Nm) -> bool {
    let threshold = circle.radius.as_i64() as i128 + clearance.as_i64() as i128;
    if threshold < 0 {
        return false;
    }
    if point_in_shape(circle.center, other) {
        return false;
    }
    shape_edges(other).is_some_and(|edges| {
        edges.iter().all(|edge| {
            point_segment_clearance_ok(circle.center, *edge, Nm::from_nm(threshold as i64))
        })
    })
}

pub fn clearance_ok(a: &Shape, b: &Shape, clearance: Nm) -> bool {
    if clearance.as_i64() < 0 || shapes_intersect(a, b) {
        return false;
    }
    match (a, b) {
        (Shape::Circle(a), Shape::Circle(b)) => {
            let threshold =
                a.radius.as_i64() as i128 + b.radius.as_i64() as i128 + clearance.as_i64() as i128;
            a.center.squared_distance(b.center) >= square(threshold)
        }
        (Shape::Circle(circle), other) | (other, Shape::Circle(circle)) => {
            circle_shape_clearance_ok(*circle, other, clearance)
        }
        (Shape::Rect(a), Shape::Rect(b)) => rect_clearance_ok(*a, *b, clearance),
        _ => {
            let a_edges = shape_edges(a).unwrap_or_default();
            let b_edges = shape_edges(b).unwrap_or_default();
            a_edges.iter().all(|a_edge| {
                b_edges
                    .iter()
                    .all(|b_edge| segments_clearance_ok(*a_edge, *b_edge, clearance))
            })
        }
    }
}

pub fn distance(a: Point, b: Point) -> i128 {
    a.squared_distance(b)
}

pub fn bounds(shape: &Shape) -> Rect {
    shape.bounds()
}

pub fn cross_product(a: Point, b: Point, c: Point) -> i128 {
    orientation(a, b, c)
}
