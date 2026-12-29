//! Moving between Earth-centered axes and latitude, longitude and height.

/// The WGS 84 ellipsoid.
const AXIS: f64 = 6_378_137.0;
const FLATTENING: f64 = 1.0 / 298.257_223_563;
const E2: f64 = FLATTENING * (2.0 - FLATTENING);

pub type Vec3 = [f64; 3];

/// Angles in radians and height above the ellipsoid in meters.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Place {
    pub latitude: f64,
    pub longitude: f64,
    pub height: f64,
}

impl Place {
    pub fn degrees(latitude: f64, longitude: f64, height: f64) -> Self {
        Self { latitude: latitude.to_radians(), longitude: longitude.to_radians(), height }
    }

    pub fn to_ecef(self) -> Vec3 {
        let (sin, cos) = self.latitude.sin_cos();
        let n = AXIS / (1.0 - E2 * sin * sin).sqrt();
        [
            (n + self.height) * cos * self.longitude.cos(),
            (n + self.height) * cos * self.longitude.sin(),
            (n * (1.0 - E2) + self.height) * sin,
        ]
    }

    pub fn from_ecef([x, y, z]: Vec3) -> Self {
        let across = x.hypot(y);
        let mut latitude = z.atan2(across * (1.0 - E2));
        let mut height = 0.0;
        for _ in 0..6 {
            let (sin, cos) = latitude.sin_cos();
            let n = AXIS / (1.0 - E2 * sin * sin).sqrt();
            // Dividing by the cosine fails at the poles, so use this form.
            height = across * cos + z * sin - AXIS * (1.0 - E2 * sin * sin).sqrt();
            latitude = z.atan2(across * (1.0 - E2 * n / (n + height)));
        }
        Self { latitude, longitude: y.atan2(x), height }
    }

    /// Unit vectors pointing east, north and up.
    pub fn axes(&self) -> [Vec3; 3] {
        let (sin_lat, cos_lat) = self.latitude.sin_cos();
        let (sin_lon, cos_lon) = self.longitude.sin_cos();
        [
            [-sin_lon, cos_lon, 0.0],
            [-sin_lat * cos_lon, -sin_lat * sin_lon, cos_lat],
            [cos_lat * cos_lon, cos_lat * sin_lon, sin_lat],
        ]
    }

    /// Azimuth clockwise from north and elevation above the horizon.
    pub fn look_at(&self, target: Vec3) -> (f64, f64) {
        let [east, north, up] = self.axes().map(|axis| dot(axis, sub(target, self.to_ecef())));
        let azimuth = east.atan2(north).rem_euclid(std::f64::consts::TAU);
        (azimuth, up.atan2(east.hypot(north)))
    }
}

pub fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

pub fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

pub fn norm(a: Vec3) -> f64 {
    dot(a, a).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn places_survive_a_round_trip() {
        for (lat, lon, height) in [(41.2748, 1.9875, 58.0), (-89.9, 170.0, 2800.0), (0.0, -180.0, -30.0)] {
            let place = Place::degrees(lat, lon, height);
            let back = Place::from_ecef(place.to_ecef());
            assert!(norm(sub(back.to_ecef(), place.to_ecef())) < 1e-6);
            assert!((back.height - height).abs() < 1e-6);
        }
    }

    #[test]
    fn straight_up_is_ninety_degrees() {
        let place = Place::degrees(41.0, 2.0, 0.0);
        let above = Place { height: 1000.0, ..place };
        assert!((place.look_at(above.to_ecef()).1.to_degrees() - 90.0).abs() < 1e-3);
        let north = Place::degrees(41.01, 2.0, 0.0);
        assert!(place.look_at(north.to_ecef()).0.sin().abs() < 1e-4);
    }
}
