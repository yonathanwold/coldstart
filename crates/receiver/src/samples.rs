//! Turning recorded bytes into complex samples.

use crate::C32;

/// How a recording stores each sample. All but one are interleaved I then Q.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    /// Two bits for I and two for Q, four bits a sample, low bits first.
    /// The levels are -3, -1, 1 and 3.
    Packed2,
    /// Signed bytes, as a HackRF writes them.
    Int8,
    /// Unsigned bytes centered on 127.5, as an RTL-SDR writes them.
    Uint8,
    /// Signed bytes with no Q, from radios that sample at an offset from the
    /// carrier. Mixing down to the carrier brings Q back.
    Real8,
    /// Little-endian 16-bit integers.
    Int16,
    /// Little-endian 32-bit floats.
    Float32,
}

impl Format {
    pub fn from_name(name: &str) -> Option<Self> {
        Some(match name {
            "packed2" => Self::Packed2,
            "int8" => Self::Int8,
            "uint8" => Self::Uint8,
            "real8" => Self::Real8,
            "int16" => Self::Int16,
            "float32" => Self::Float32,
            _ => return None,
        })
    }

    /// Bits in one sample.
    pub fn bits(self) -> usize {
        match self {
            Self::Packed2 => 4,
            Self::Real8 => 8,
            Self::Int8 | Self::Uint8 => 16,
            Self::Int16 => 32,
            Self::Float32 => 64,
        }
    }

    /// Appends the samples in `bytes` to `out`. A sample split across the end
    /// is dropped, so callers should pass whole samples (multiples of 8 bytes
    /// always are).
    pub fn decode(self, bytes: &[u8], out: &mut Vec<C32>) {
        match self {
            Self::Packed2 => {
                const LEVEL: [f32; 4] = [-3.0, -1.0, 1.0, 3.0];
                let level = |n: u8| C32::new(LEVEL[(n & 3) as usize], LEVEL[(n >> 2 & 3) as usize]);
                out.extend(bytes.iter().flat_map(|&b| [level(b), level(b >> 4)]));
            }
            Self::Int8 => out.extend(
                bytes.as_chunks::<2>().0.iter().map(|b| C32::new(b[0] as i8 as f32, b[1] as i8 as f32)),
            ),
            Self::Uint8 => out.extend(
                bytes.as_chunks::<2>().0.iter().map(|b| C32::new(b[0] as f32 - 127.5, b[1] as f32 - 127.5)),
            ),
            Self::Real8 => out.extend(bytes.iter().map(|&b| C32::new(b as i8 as f32, 0.0))),
            Self::Int16 => out.extend(bytes.as_chunks::<4>().0.iter().map(|b| {
                C32::new(i16::from_le_bytes([b[0], b[1]]) as f32, i16::from_le_bytes([b[2], b[3]]) as f32)
            })),
            Self::Float32 => out.extend(bytes.as_chunks::<8>().0.iter().map(|b| {
                C32::new(
                    f32::from_le_bytes([b[0], b[1], b[2], b[3]]),
                    f32::from_le_bytes([b[4], b[5], b[6], b[7]]),
                )
            })),
        }
    }
}

/// Packs samples into [`Format::Packed2`]. `sigma` is the standard deviation of
/// one component: the outer levels start there, which loses about 0.5 dB.
pub fn pack2(samples: &[C32], sigma: f32) -> Vec<u8> {
    let level = |v: f32| -> u8 {
        match v {
            v if v < -sigma => 0,
            v if v < 0.0 => 1,
            v if v < sigma => 2,
            _ => 3,
        }
    };
    let nibble = |s: C32| level(s.re) | level(s.im) << 2;
    samples.as_chunks::<2>().0.iter().map(|p| nibble(p[0]) | nibble(p[1]) << 4).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packing_keeps_sign_and_size() {
        let samples = [C32::new(-9.0, -0.1), C32::new(0.1, 9.0)];
        let mut out = Vec::new();
        Format::Packed2.decode(&pack2(&samples, 1.0), &mut out);
        assert_eq!(out, [C32::new(-3.0, -1.0), C32::new(1.0, 3.0)]);
    }

    #[test]
    fn integer_formats_are_little_endian_and_centered() {
        let mut out = Vec::new();
        Format::Int16.decode(&[0x01, 0x00, 0xff, 0xff], &mut out);
        Format::Uint8.decode(&[127, 128], &mut out);
        Format::Int8.decode(&[0x80, 0x7f], &mut out);
        Format::Real8.decode(&[0xfe], &mut out);
        assert_eq!(
            out,
            [C32::new(1.0, -1.0), C32::new(-0.5, 0.5), C32::new(-128.0, 127.0), C32::new(-2.0, 0.0)]
        );
    }
}
