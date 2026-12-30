//! Reading the message each satellite sends.
//!
//! The message arrives at 50 bits a second. Thirty bits make a word, ten words
//! a subframe, and five subframes a frame, so a frame takes 30 seconds.
//! Subframe 1 describes the satellite's clock, 2 and 3 its orbit. Until all
//! three have arrived the satellite's ranges are useless.

use crate::C32;
use crate::orbit::{Ephemeris, Ionosphere};

/// Code periods (milliseconds) in one bit.
pub const PERIODS_PER_BIT: usize = 20;
pub const BITS_PER_WORD: usize = 30;
pub const WORDS: usize = 10;
/// Seconds in one subframe.
pub const SUBFRAME: f64 = 6.0;
/// The first eight bits of every subframe.
const PREAMBLE: u8 = 0b1000_1011;

/// One subframe's 24 data bits from each word, or `None` where a word has not
/// arrived or failed its parity check.
type Words = [Option<u32>; WORDS];

/// Something newly learned from the message.
#[derive(Clone, Debug)]
pub enum Learned {
    /// Found where bits begin.
    Bits,
    /// Found where subframes begin, so the time of transmission is known.
    Time {
        seconds_of_week: f64,
        /// It said something else before, and that was wrong.
        corrected: bool,
    },
    /// Received one word.
    Word {
        subframe: u8,
        index: usize,
        data: Option<u32>,
        period: usize,
    },
    /// Subframes 1 to 3 are complete.
    Orbit(Box<Ephemeris>),
    Ionosphere(Ionosphere),
}

/// Where a subframe starts, and when it was sent.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Anchor {
    bit: usize,
    /// Which subframe of the five, from 1.
    subframe: u8,
    /// Seconds into the GPS week at which its first bit left the satellite.
    sent: f64,
    /// All bits are inverted: the carrier loop locked half a turn away.
    inverted: bool,
}

pub struct Decoder {
    prn: u8,
    /// Period at which the first whole bit starts.
    first_period: Option<usize>,
    bits: Vec<bool>,
    anchor: Option<Anchor>,
    /// Whether the next subframe started where the anchor said it would.
    sure: bool,
    /// Words read so far, counted from the first whole word before the anchor.
    next_word: usize,
    subframes: [Words; 5],
    /// Where the satellite is, from this signal's own message or, until that
    /// has arrived, from wherever else the receiver heard it.
    pub ephemeris: Option<Ephemeris>,
}

impl Decoder {
    pub fn new(prn: u8) -> Self {
        Self {
            prn,
            first_period: None,
            bits: Vec::new(),
            anchor: None,
            sure: false,
            next_word: 0,
            subframes: [[None; WORDS]; 5],
            ephemeris: None,
        }
    }

    pub fn has_bits(&self) -> bool {
        self.first_period.is_some()
    }

    /// Seconds into the GPS week at which code period `period` was sent.
    pub fn sent(&self, period: usize) -> Option<f64> {
        let anchor = self.anchor?;
        let start = self.first_period? + anchor.bit * PERIODS_PER_BIT;
        Some(anchor.sent + (period as f64 - start as f64) * 0.001)
    }

    /// The bits read so far with their polarity fixed, and the period at which
    /// the first one starts.
    pub fn bits(&self) -> (&[bool], usize, bool) {
        let inverted = self.anchor.is_some_and(|a| a.inverted);
        (&self.bits, self.first_period.unwrap_or(0), inverted)
    }

    /// Reads whatever has become readable. `prompts` holds the prompt value of
    /// every period since tracking began.
    pub fn read(&mut self, prompts: &[C32]) -> Vec<Learned> {
        let mut learned = Vec::new();
        let first = match self.first_period {
            Some(first) => first,
            None => {
                let Some(first) = find_bits(prompts) else {
                    return learned;
                };
                self.first_period = Some(first);
                learned.push(Learned::Bits);
                first
            }
        };

        while let Some(bit) = prompts.get(first + self.bits.len() * PERIODS_PER_BIT..)
            && bit.len() >= PERIODS_PER_BIT
        {
            let sum: f32 = bit[..PERIODS_PER_BIT].iter().map(|p| p.re).sum();
            self.bits.push(sum < 0.0);
        }

        if self.anchor.is_none() {
            self.anchor = subframes(&self.bits).next();
            if let Some(anchor) = self.anchor {
                learned.push(Learned::Time { seconds_of_week: anchor.sent, corrected: false });
            }
        }
        if let Some(anchor) = self.anchor.filter(|_| !self.sure)
            && let Some(proven) = proven_subframe(&self.bits)
        {
            self.sure = true;
            if proven != anchor {
                self.anchor = Some(proven);
                self.next_word = 0;
                self.subframes = [[None; WORDS]; 5];
                learned.push(Learned::Time { seconds_of_week: proven.sent, corrected: true });
            }
        }
        if let Some(anchor) = self.anchor {
            self.read_words(anchor, first, &mut learned);
        }
        learned
    }

    /// Reads every whole word on either side of the anchor. A recording that
    /// starts halfway through a subframe still has useful words before the
    /// first preamble, and using them can save most of a frame.
    fn read_words(&mut self, anchor: Anchor, first_period: usize, learned: &mut Vec<Learned>) {
        // Parity needs the last two bits of the word before.
        let words_before = (anchor.bit.saturating_sub(2)) / BITS_PER_WORD;
        let origin = anchor.bit - words_before * BITS_PER_WORD;
        loop {
            let start = origin + self.next_word * BITS_PER_WORD;
            if start + BITS_PER_WORD > self.bits.len() {
                return;
            }
            let data = word(&self.bits, start, anchor.inverted);
            // Words since the anchor, then which subframe and word that is.
            let since = self.next_word as i64 - words_before as i64;
            let index = since.rem_euclid(WORDS as i64) as usize;
            let subframe = (anchor.subframe as i64 - 1 + since.div_euclid(WORDS as i64)).rem_euclid(5);
            self.next_word += 1;
            learned.push(Learned::Word {
                subframe: subframe as u8 + 1,
                index,
                data,
                period: first_period + start * PERIODS_PER_BIT,
            });
            let slot = &mut self.subframes[subframe as usize][index];
            *slot = data.or(*slot);

            if subframe < 3 {
                let [one, two, three, ..] = &self.subframes;
                if let Some(ephemeris) = Ephemeris::from_words(self.prn, one, two, three)
                    && self.ephemeris.as_ref() != Some(&ephemeris)
                {
                    self.ephemeris = Some(ephemeris.clone());
                    learned.push(Learned::Orbit(Box::new(ephemeris)));
                }
            } else if subframe == 3 && index == WORDS - 1 {
                if let Some(ionosphere) = Ionosphere::from_words(&self.subframes[3]) {
                    learned.push(Learned::Ionosphere(ionosphere));
                }
                self.subframes[3] = [None; WORDS];
            }
        }
    }
}

/// Works out which millisecond bits start on.
///
/// Adding up twenty periods gives the most when they all belong to one bit, so
/// each of the twenty possible starts is scored over the same second or more.
fn find_bits(prompts: &[C32]) -> Option<usize> {
    /// The carrier loop is still settling before this.
    const SETTLE: usize = 200;
    const SPAN: usize = 1200;
    if prompts.len() < SETTLE + SPAN || !prompts.len().is_multiple_of(100) {
        return None;
    }
    let recent = &prompts[prompts.len() - SPAN..];
    let mut scores: [(f32, usize); PERIODS_PER_BIT] = std::array::from_fn(|start| {
        let score = recent[start..SPAN - PERIODS_PER_BIT + start]
            .as_chunks::<PERIODS_PER_BIT>()
            .0
            .iter()
            .map(|bit| bit.iter().map(|p| p.re).sum::<f32>().powi(2))
            .sum();
        (score, (prompts.len() - SPAN + start) % PERIODS_PER_BIT)
    });
    scores.sort_by(|a, b| b.0.total_cmp(&a.0));
    // The runner-up is one millisecond away and scores about 10% less.
    let clear = scores[0].0 > 1.03 * scores[1].0;
    clear.then(|| SETTLE.next_multiple_of(PERIODS_PER_BIT) + scores[0].1)
}

/// Looks for a subframe that is followed by the next one.
///
/// Nothing stops the preamble from turning up in the middle of a message. Page
/// 13 of subframe 4 even has it upside down at the start of a word, and all the
/// satellites send that page at the same time. What gives it away is that it
/// isn't there again six seconds later.
fn proven_subframe(bits: &[bool]) -> Option<Anchor> {
    const LENGTH: usize = WORDS * BITS_PER_WORD;
    let starts: Vec<Anchor> = subframes(bits).collect();
    let next = |a: &Anchor| {
        starts.iter().any(|b| {
            b.bit == a.bit + LENGTH
                && b.inverted == a.inverted
                && b.subframe == a.subframe % 5 + 1
                && b.sent == (a.sent + SUBFRAME) % (100_800.0 * SUBFRAME)
        })
    };
    starts.iter().find(|a| next(a)).copied()
}

/// Everywhere the preamble is followed by two words that pass parity.
fn subframes(bits: &[bool]) -> impl Iterator<Item = Anchor> {
    let last = (bits.len() + 1).saturating_sub(2 * BITS_PER_WORD);
    (2..last).filter_map(|bit| {
        let seen = bits[bit..bit + 8].iter().fold(0u8, |n, &b| n << 1 | b as u8);
        let inverted = match seen {
            PREAMBLE => false,
            n if n == !PREAMBLE => true,
            _ => return None,
        };
        word(bits, bit, inverted)?;
        let handover = word(bits, bit + BITS_PER_WORD, inverted)?;
        let subframe = field(handover, 20, 3) as u8;
        let count = field(handover, 1, 17);
        // The count is when the *next* subframe starts, in units of 6 seconds.
        let valid = (1..=5).contains(&subframe) && count < 100_800;
        valid.then(|| Anchor {
            bit,
            subframe,
            sent: (count as f64 - 1.0).rem_euclid(100_800.0) * SUBFRAME,
            inverted,
        })
    })
}

/// The 24 data bits of the word starting at `start`, if its parity is right.
fn word(bits: &[bool], start: usize, inverted: bool) -> Option<u32> {
    let bit = |i: usize| (bits[i] ^ inverted) as u32;
    let received = (start..start + BITS_PER_WORD).fold(0, |n, i| n << 1 | bit(i));
    check(received, bit(start - 2), bit(start - 1))
}

/// Undoes the encoding of one 30-bit word and checks its six parity bits
/// (IS-GPS-200, table 20-XIV). `d29` and `d30` end the previous word.
pub fn check(received: u32, d29: u32, d30: u32) -> Option<u32> {
    let data = if d30 == 1 { !(received >> 6) } else { received >> 6 } & 0xff_ffff;
    (parity(data, d29, d30) == received & 0x3f).then_some(data)
}

/// The six parity bits for 24 data bits.
pub fn parity(data: u32, d29: u32, d30: u32) -> u32 {
    /// Which data bits go into each parity bit, first data bit on the left.
    const MASKS: [u32; 6] = [
        0b1110_1100_0111_1100_1101_0010,
        0b0111_0110_0011_1110_0110_1001,
        0b1011_1011_0001_1111_0011_0100,
        0b0101_1101_1000_1111_1001_1010,
        0b1010_1110_1100_0111_1100_1101,
        0b0010_1101_1110_1010_0010_0111,
    ];
    let previous = [d29, d30, d29, d30, d30, d29];
    MASKS.iter().zip(previous).fold(0, |n, (mask, carry)| n << 1 | ((data & mask).count_ones() & 1) ^ carry)
}

/// `length` bits of a word's data starting at bit `first`, counting from 1 as
/// the specification does.
pub fn field(data: u32, first: usize, length: usize) -> u32 {
    data >> (25 - first - length) & ((1 << length) - 1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::message::encode;

    #[test]
    fn parity_catches_any_one_or_two_wrong_bits() {
        let data = 0x8b_1234;
        for (d29, d30) in [(0, 0), (0, 1), (1, 0), (1, 1)] {
            let sent = if d30 == 1 { !data & 0xff_ffff } else { data };
            let good = sent << 6 | parity(data, d29, d30);
            assert_eq!(check(good, d29, d30), Some(data));
            for a in 0..30 {
                for b in 0..30 {
                    let bad = good ^ (1 << a) ^ if a == b { 0 } else { 1 << b };
                    assert_eq!(check(bad, d29, d30), None);
                }
            }
        }
    }

    #[test]
    fn a_preamble_in_the_wrong_place_is_found_out() {
        let subframe = |id: u32, start: u32| {
            let mut data = [0xaa_aaaa; WORDS];
            data[0] = 0x8b << 16;
            data[1] = (start + 1) << 7 | id << 2;
            if id == 4 {
                // Page 13 starts its third word with the preamble upside down.
                // The fourth then passes for the time.
                data[2] = 0b0111_0100 << 16;
                data[3] = 5000 << 7 | 2 << 2;
            }
            encode(&data)
        };
        let bits: Vec<f32> = (0..4).flat_map(|n| subframe((3 + n) % 5 + 1, 1000 + n)).collect();
        // Starting just after the real preamble.
        let prompts: Vec<C32> =
            bits[40..].iter().flat_map(|&b| [C32::new(b, 0.0); PERIODS_PER_BIT]).collect();
        let mut decoder = Decoder::new(1);
        let mut times = Vec::new();
        for end in (100..=prompts.len()).step_by(20) {
            times.extend(decoder.read(&prompts[..end]).into_iter().filter_map(|l| match l {
                Learned::Time { seconds_of_week, corrected } => Some((seconds_of_week, corrected)),
                _ => None,
            }));
        }
        assert_eq!(times, [(4999.0 * SUBFRAME, false), (1001.0 * SUBFRAME, true)]);
        assert_eq!(decoder.sent(0), Some(1000.0 * SUBFRAME + 40.0 * 0.02));
    }

    #[test]
    fn fields_count_from_one() {
        assert_eq!(field(0x80_0001, 1, 1), 1);
        assert_eq!(field(0x80_0001, 24, 1), 1);
        assert_eq!(field(0x8b_0000, 1, 8), 0x8b);
    }
}
