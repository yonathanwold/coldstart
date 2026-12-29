//! The C/A code: a fixed pattern of 1,023 chips, different for each satellite,
//! that repeats every millisecond. Knowing the pattern is what lets a receiver
//! pull a signal out from far below the noise.

use crate::CHIPS;

/// Which two stages of the second shift register each satellite adds together,
/// from table 3-Ia of IS-GPS-200. The first entry is PRN 1.
const TAPS: [(usize, usize); 32] = [
    (2, 6),
    (3, 7),
    (4, 8),
    (5, 9),
    (1, 9),
    (2, 10),
    (1, 8),
    (2, 9),
    (3, 10),
    (2, 3),
    (3, 4),
    (5, 6),
    (6, 7),
    (7, 8),
    (8, 9),
    (9, 10),
    (1, 4),
    (2, 5),
    (3, 6),
    (4, 7),
    (5, 8),
    (6, 9),
    (1, 3),
    (4, 6),
    (5, 7),
    (6, 8),
    (7, 9),
    (8, 10),
    (1, 6),
    (2, 7),
    (3, 8),
    (4, 9),
];

pub const PRNS: std::ops::RangeInclusive<u8> = 1..=TAPS.len() as u8;

/// One period of a satellite's code as +1 and -1, where a binary 1 is -1.
pub fn chips(prn: u8) -> [i8; CHIPS] {
    let (a, b) = TAPS[prn as usize - 1];
    let mut g1 = [1u8; 10];
    let mut g2 = [1u8; 10];
    std::array::from_fn(|_| {
        let bit = g1[9] ^ g2[a - 1] ^ g2[b - 1];
        let feed1 = g1[2] ^ g1[9];
        let feed2 = g2[1] ^ g2[2] ^ g2[5] ^ g2[7] ^ g2[8] ^ g2[9];
        g1.rotate_right(1);
        g2.rotate_right(1);
        g1[0] = feed1;
        g2[0] = feed2;
        1 - 2 * bit as i8
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The specification lists the first ten chips of every code in octal.
    #[test]
    fn first_ten_chips_match_the_specification() {
        let table = [
            0o1440, 0o1620, 0o1710, 0o1744, 0o1133, 0o1455, 0o1131, 0o1454, 0o1626, 0o1504, 0o1642, 0o1750,
            0o1764, 0o1772, 0o1775, 0o1776, 0o1156, 0o1467, 0o1633, 0o1715, 0o1746, 0o1763, 0o1063, 0o1706,
            0o1743, 0o1761, 0o1770, 0o1774, 0o1127, 0o1453, 0o1625, 0o1712,
        ];
        for prn in PRNS {
            let first = chips(prn)[..10].iter().fold(0, |n, &c| n << 1 | (c < 0) as u32);
            assert_eq!(first, table[prn as usize - 1], "PRN {prn}");
        }
    }

    /// Gold codes line up with themselves only at zero offset, and never with
    /// each other. Every other correlation is one of three small values.
    #[test]
    fn codes_only_match_themselves() {
        let correlate = |a: &[i8], b: &[i8], shift: usize| -> i32 {
            (0..CHIPS).map(|i| a[i] as i32 * b[(i + shift) % CHIPS] as i32).sum()
        };
        let (one, two) = (chips(1), chips(2));
        assert_eq!(correlate(&one, &one, 0), 1023);
        for shift in 0..CHIPS {
            if shift > 0 {
                assert!([-65, -1, 63].contains(&correlate(&one, &one, shift)));
            }
            assert!([-65, -1, 63].contains(&correlate(&one, &two, shift)));
        }
    }
}
