//! OpenCV's `Subdiv2D` (incremental Delaunay triangulation with quad edges), ported closely so
//! that `getTriangleList` returns the same triangles in the same order.

const NEXT_AROUND_LEFT: i32 = 0x13;
const PREV_AROUND_ORG: i32 = 0x11;
const PREV_AROUND_DST: i32 = 0x33;
const PREV_AROUND_LEFT: i32 = 0x20;

#[derive(Clone, Copy, Default)]
struct QuadEdge {
    next: [i32; 4],
    pt: [i32; 4],
}

impl QuadEdge {
    fn new(edge: i32) -> Self {
        Self {
            next: [edge, edge + 3, edge + 2, edge + 1],
            pt: [0; 4],
        }
    }
}

#[derive(Clone, Copy)]
struct Vertex {
    first_edge: i32,
    pt: (f32, f32),
}

impl Default for Vertex {
    fn default() -> Self {
        Self {
            first_edge: 0,
            pt: (0., 0.),
        }
    }
}

pub struct Subdiv2D {
    vtx: Vec<Vertex>,
    qedges: Vec<QuadEdge>,
    free_qedge: i32,
    free_point: i32,
    recent_edge: i32,
    top_left: (f32, f32),
    bottom_right: (f32, f32),
}

fn triangle_area(a: (f32, f32), b: (f32, f32), c: (f32, f32)) -> f64 {
    (b.0 as f64 - a.0 as f64) * (c.1 as f64 - a.1 as f64)
        - (b.1 as f64 - a.1 as f64) * (c.0 as f64 - a.0 as f64)
}

fn in_circle(pt: (f32, f32), a: (f32, f32), b: (f32, f32), c: (f32, f32)) -> i32 {
    let eps = f32::EPSILON as f64 * 0.125;
    let sq = |p: (f32, f32)| p.0 as f64 * p.0 as f64 + p.1 as f64 * p.1 as f64;
    let mut val = sq(a) * triangle_area(b, c, pt);
    val -= sq(b) * triangle_area(a, c, pt);
    val += sq(c) * triangle_area(a, b, pt);
    val -= sq(pt) * triangle_area(a, b, c);
    if val > eps {
        1
    } else if val < -eps {
        -1
    } else {
        0
    }
}

enum Location {
    Inside,
    Vertex,
    OnEdge,
    Error,
}

impl Subdiv2D {
    /// `cv2.Subdiv2D((x, y, width, height))`.
    pub fn new(rect: (i64, i64, i64, i64)) -> Self {
        let big = 6f32 * rect.2.max(rect.3) as f32;
        let (rx, ry) = (rect.0 as f32, rect.1 as f32);
        let mut s = Self {
            vtx: vec![Vertex::default()],
            qedges: vec![QuadEdge::default()],
            free_qedge: 0,
            free_point: 0,
            recent_edge: 0,
            top_left: (rx, ry),
            bottom_right: (rx + rect.2 as f32, ry + rect.3 as f32),
        };
        let pa = s.new_point((rx + big, ry));
        let pb = s.new_point((rx, ry + big));
        let pc = s.new_point((rx - big, ry - big));
        let ab = s.new_edge();
        let bc = s.new_edge();
        let ca = s.new_edge();
        s.set_edge_points(ab, pa, pb);
        s.set_edge_points(bc, pb, pc);
        s.set_edge_points(ca, pc, pa);
        s.splice(ab, ca ^ 2);
        s.splice(bc, ab ^ 2);
        s.splice(ca, bc ^ 2);
        s.recent_edge = ab;
        s
    }

    fn next_edge(&self, e: i32) -> i32 {
        self.qedges[(e >> 2) as usize].next[(e & 3) as usize]
    }

    fn rotate(e: i32, r: i32) -> i32 {
        (e & !3) + ((e + r) & 3)
    }

    fn get_edge(&self, e: i32, kind: i32) -> i32 {
        let e = self.qedges[(e >> 2) as usize].next[((e + kind) & 3) as usize];
        (e & !3) + ((e + (kind >> 4)) & 3)
    }

    fn org(&self, e: i32) -> i32 {
        self.qedges[(e >> 2) as usize].pt[(e & 3) as usize]
    }

    fn dst(&self, e: i32) -> i32 {
        self.qedges[(e >> 2) as usize].pt[((e + 2) & 3) as usize]
    }

    fn pt(&self, v: i32) -> (f32, f32) {
        self.vtx[v as usize].pt
    }

    fn splice(&mut self, a: i32, b: i32) {
        let a_next = self.next_edge(a);
        let b_next = self.next_edge(b);
        let a_rot = Self::rotate(a_next, 1);
        let b_rot = Self::rotate(b_next, 1);
        self.qedges[(a >> 2) as usize].next[(a & 3) as usize] = b_next;
        self.qedges[(b >> 2) as usize].next[(b & 3) as usize] = a_next;
        // the C++ code swaps through references: read the rotated slots after the first swap
        let a_rot_next = self.next_edge(a_rot);
        let b_rot_next = self.next_edge(b_rot);
        self.qedges[(a_rot >> 2) as usize].next[(a_rot & 3) as usize] = b_rot_next;
        self.qedges[(b_rot >> 2) as usize].next[(b_rot & 3) as usize] = a_rot_next;
    }

    fn set_edge_points(&mut self, e: i32, org: i32, dst: i32) {
        self.qedges[(e >> 2) as usize].pt[(e & 3) as usize] = org;
        self.qedges[(e >> 2) as usize].pt[((e + 2) & 3) as usize] = dst;
        self.vtx[org as usize].first_edge = e;
        self.vtx[dst as usize].first_edge = e ^ 2;
    }

    fn connect_edges(&mut self, a: i32, b: i32) -> i32 {
        let e = self.new_edge();
        let left = self.get_edge(a, NEXT_AROUND_LEFT);
        self.splice(e, left);
        self.splice(e ^ 2, b);
        let (o, d) = (self.dst(a), self.org(b));
        self.set_edge_points(e, o, d);
        e
    }

    fn swap_edges(&mut self, e: i32) {
        let se = e ^ 2;
        let a = self.get_edge(e, PREV_AROUND_ORG);
        let b = self.get_edge(se, PREV_AROUND_ORG);
        self.splice(e, a);
        self.splice(se, b);
        let (da, db) = (self.dst(a), self.dst(b));
        self.set_edge_points(e, da, db);
        let la = self.get_edge(a, NEXT_AROUND_LEFT);
        self.splice(e, la);
        let lb = self.get_edge(b, NEXT_AROUND_LEFT);
        self.splice(se, lb);
    }

    fn is_right_of(&self, pt: (f32, f32), e: i32) -> i32 {
        let area = triangle_area(pt, self.pt(self.dst(e)), self.pt(self.org(e)));
        (area > 0.) as i32 - (area < 0.) as i32
    }

    fn new_edge(&mut self) -> i32 {
        if self.free_qedge <= 0 {
            self.qedges.push(QuadEdge::default());
            self.free_qedge = (self.qedges.len() - 1) as i32;
        }
        let e = self.free_qedge * 4;
        self.free_qedge = self.qedges[(e >> 2) as usize].next[1];
        self.qedges[(e >> 2) as usize] = QuadEdge::new(e);
        e
    }

    fn delete_edge(&mut self, e: i32) {
        let p = self.get_edge(e, PREV_AROUND_ORG);
        self.splice(e, p);
        let se = e ^ 2;
        let p = self.get_edge(se, PREV_AROUND_ORG);
        self.splice(se, p);
        let q = (e >> 2) as usize;
        self.qedges[q].next[0] = 0;
        self.qedges[q].next[1] = self.free_qedge;
        self.free_qedge = q as i32;
    }

    fn new_point(&mut self, pt: (f32, f32)) -> i32 {
        if self.free_point == 0 {
            self.vtx.push(Vertex::default());
            self.free_point = (self.vtx.len() - 1) as i32;
        }
        let v = self.free_point;
        self.free_point = self.vtx[v as usize].first_edge;
        self.vtx[v as usize] = Vertex { first_edge: 0, pt };
        v
    }

    fn locate(&mut self, pt: (f32, f32)) -> (Location, i32) {
        let max_edges = (self.qedges.len() * 4) as i32;
        let mut edge = self.recent_edge;
        let mut location = Location::Error;
        let mut right_of_curr = self.is_right_of(pt, edge);
        if right_of_curr > 0 {
            edge ^= 2;
            right_of_curr = -right_of_curr;
        }
        for _ in 0..max_edges {
            let onext = self.next_edge(edge);
            let dprev = self.get_edge(edge, PREV_AROUND_DST);
            let right_of_onext = self.is_right_of(pt, onext);
            let right_of_dprev = self.is_right_of(pt, dprev);
            if right_of_dprev > 0 {
                if right_of_onext > 0 || (right_of_onext == 0 && right_of_curr == 0) {
                    location = Location::Inside;
                    break;
                }
                right_of_curr = right_of_onext;
                edge = onext;
            } else if right_of_onext > 0 {
                if right_of_dprev == 0 && right_of_curr == 0 {
                    location = Location::Inside;
                    break;
                }
                right_of_curr = right_of_dprev;
                edge = dprev;
            } else if right_of_curr == 0 && self.is_right_of(self.pt(self.dst(onext)), edge) >= 0 {
                edge ^= 2;
            } else {
                right_of_curr = right_of_onext;
                edge = onext;
            }
        }
        self.recent_edge = edge;
        if let Location::Inside = location {
            let (o, d) = (self.pt(self.org(edge)), self.pt(self.dst(edge)));
            let t1 = (pt.0 - o.0).abs() as f64 + (pt.1 - o.1).abs() as f64;
            let t2 = (pt.0 - d.0).abs() as f64 + (pt.1 - d.1).abs() as f64;
            let t3 = (o.0 - d.0).abs() as f64 + (o.1 - d.1).abs() as f64;
            let eps = f32::EPSILON as f64;
            if t1 < eps || t2 < eps {
                return (Location::Vertex, 0);
            } else if (t1 < t3 || t2 < t3) && triangle_area(pt, o, d).abs() < eps {
                return (Location::OnEdge, edge);
            }
            return (Location::Inside, edge);
        }
        (location, 0)
    }

    /// `insert(pt)`; points outside the rectangle are ignored (OpenCV raises an error).
    pub fn insert(&mut self, pt: (f32, f32)) {
        if pt.0 < self.top_left.0
            || pt.1 < self.top_left.1
            || pt.0 >= self.bottom_right.0
            || pt.1 >= self.bottom_right.1
        {
            return;
        }
        let (location, mut curr_edge) = self.locate(pt);
        match location {
            Location::Error | Location::Vertex => return,
            Location::OnEdge => {
                let deleted = curr_edge;
                curr_edge = self.get_edge(curr_edge, PREV_AROUND_ORG);
                self.recent_edge = curr_edge;
                self.delete_edge(deleted);
            }
            Location::Inside => {}
        }
        let curr_point = self.new_point(pt);
        let mut base_edge = self.new_edge();
        let first_point = self.org(curr_edge);
        self.set_edge_points(base_edge, first_point, curr_point);
        self.splice(base_edge, curr_edge);
        loop {
            base_edge = self.connect_edges(curr_edge, base_edge ^ 2);
            curr_edge = self.get_edge(base_edge, PREV_AROUND_ORG);
            if self.dst(curr_edge) == first_point {
                break;
            }
        }
        curr_edge = self.get_edge(base_edge, PREV_AROUND_ORG);
        let max_edges = self.qedges.len() * 4;
        for _ in 0..max_edges {
            let temp_edge = self.get_edge(curr_edge, PREV_AROUND_ORG);
            let temp_dst = self.dst(temp_edge);
            let curr_org = self.org(curr_edge);
            let curr_dst = self.dst(curr_edge);
            if self.is_right_of(self.pt(temp_dst), curr_edge) > 0
                && in_circle(
                    self.pt(curr_org),
                    self.pt(temp_dst),
                    self.pt(curr_dst),
                    self.pt(curr_point),
                ) < 0
            {
                self.swap_edges(curr_edge);
                curr_edge = self.get_edge(curr_edge, PREV_AROUND_ORG);
            } else if curr_org == first_point {
                break;
            } else {
                let n = self.next_edge(curr_edge);
                curr_edge = self.get_edge(n, PREV_AROUND_LEFT);
            }
        }
    }

    /// `getTriangleList()`: corners of the triangles inside the rectangle.
    pub fn triangles(&self) -> Vec<[(f32, f32); 3]> {
        let total = self.qedges.len() * 4;
        let mut mask = vec![false; total];
        let (x, y) = self.top_left;
        let (w, h) = (self.bottom_right.0 - x, self.bottom_right.1 - y);
        let contains = |p: (f32, f32)| x <= p.0 && p.0 < x + w && y <= p.1 && p.1 < y + h;
        let mut result = Vec::new();
        let mut i = 4;
        while i < total {
            if !mask[i] {
                let ea = i as i32;
                let a = self.pt(self.org(ea));
                if contains(a) {
                    let eb = self.get_edge(ea, NEXT_AROUND_LEFT);
                    let b = self.pt(self.org(eb));
                    if contains(b) {
                        let ec = self.get_edge(eb, NEXT_AROUND_LEFT);
                        let c = self.pt(self.org(ec));
                        if contains(c) {
                            mask[ea as usize] = true;
                            mask[eb as usize] = true;
                            mask[ec as usize] = true;
                            result.push([a, b, c]);
                        }
                    }
                }
            }
            i += 2;
        }
        result
    }
}
