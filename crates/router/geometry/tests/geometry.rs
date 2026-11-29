use humming_router_geometry::*;
use humming_router_types::Nm;

fn point(x: i64, y: i64) -> Point {
    Point::new(Nm::from_nm(x), Nm::from_nm(y))
}

#[test]
fn segment_rectangle_intersection_is_exact() {
    let segment = Segment::new(point(0, 0), point(10, 0));
    let rect = Rect::new(point(5, -1), point(6, 1));
    assert!(segment_intersects_shape(&segment, &Shape::Rect(rect)));
    assert!(!segment_intersects_shape(
        &segment,
        &Shape::Rect(Rect::new(point(5, 1), point(6, 2)))
    ));
}

#[test]
fn clearance_uses_integer_distances() {
    let a = Shape::Circle(Circle::new(point(0, 0), Nm::from_nm(100)));
    let b = Shape::Circle(Circle::new(point(250, 0), Nm::from_nm(100)));
    assert!(clearance_ok(&a, &b, Nm::from_nm(50)));
    assert!(!clearance_ok(&a, &b, Nm::from_nm(51)));
}

#[test]
fn spatial_queries_are_sorted_and_exact_at_the_envelope_boundary() {
    let mut index = SpatialIndex::new();
    index.insert(9, Rect::new(point(20, 20), point(30, 30)));
    index.insert(2, Rect::new(point(0, 0), point(10, 10)));
    index.insert(5, Rect::new(point(10, 0), point(20, 10)));

    assert_eq!(
        index.query_rect(Rect::new(point(0, 0), point(10, 10))),
        vec![2, 5]
    );
    assert_eq!(
        index.query_rect(Rect::new(point(100, 100), point(101, 101))),
        Vec::<u64>::new()
    );
}

#[test]
fn spatial_query_reuses_a_sorted_buffer() {
    let mut index = SpatialIndex::new();
    index.insert(9, Rect::new(point(20, 20), point(30, 30)));
    index.insert(2, Rect::new(point(0, 0), point(10, 10)));
    index.insert(5, Rect::new(point(10, 0), point(20, 10)));
    let mut ids = vec![99, 100];

    index.query_rect_into(Rect::new(point(0, 0), point(10, 10)), &mut ids);
    assert_eq!(ids, vec![2, 5]);
    index.query_rect_into(Rect::new(point(100, 100), point(101, 101)), &mut ids);
    assert!(ids.is_empty());
}

#[test]
fn polygon_bounds_include_every_vertex() {
    let polygon = Polygon::new(vec![
        point(10, 10),
        point(20, 10),
        point(20, 20),
        point(0, 20),
    ]);
    assert_eq!(polygon.bounds(), Rect::new(point(0, 10), point(20, 20)));
    let shape = Shape::Polygon(polygon);
    assert!(point_in_shape(point(15, 15), &shape));
    assert!(!point_in_shape(point(-1, 15), &shape));
}

#[test]
fn seeded_geometry_properties_are_symmetric() {
    let mut seed = 0x4d59_5df4_d0f3_3173_u64;
    for _ in 0..256 {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
        let x = (seed % 2000) as i64 - 1000;
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
        let y = (seed % 2000) as i64 - 1000;
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
        let radius = (seed % 200) as i64 + 1;
        let a = Shape::Circle(Circle::new(point(x, y), Nm::from_nm(radius)));
        let b = Shape::Rect(Rect::new(point(x + 150, y - 50), point(x + 350, y + 50)));

        assert_eq!(shapes_intersect(&a, &b), shapes_intersect(&b, &a));
        assert_eq!(
            clearance_ok(&a, &b, Nm::from_nm(25)),
            clearance_ok(&b, &a, Nm::from_nm(25))
        );
    }
}
