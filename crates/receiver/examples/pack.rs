//! Cuts a clip out of a recording and shrinks it for the web page.
//!
//! cargo run --release --example pack -- <in> <format> <rate> <offset> <from> <seconds> <out>
//!
//! The rate and the offset of the GPS carrier are in Hz.

use receiver::resample::Tuner;
use receiver::samples::{Format, pack2};
use receiver::{C32, RATE};
use std::io::{Read, Seek, SeekFrom, Write};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [input, format, rate, offset, from, seconds, output] = args.as_slice() else {
        return Err("usage: pack <in> <format> <rate> <offset> <from> <seconds> <out>".into());
    };
    let format = Format::from_name(format).ok_or("unknown format")?;
    let (rate, offset): (f64, f64) = (rate.parse()?, offset.parse()?);
    let (from, seconds): (f64, f64) = (from.parse()?, seconds.parse()?);
    // Whole groups of eight, so that no format starts in the middle of a sample.
    let bytes = |seconds: f64| (seconds * rate / 8.0) as u64 * format.bits() as u64;
    let mut file = std::fs::File::open(input)?;
    file.seek(SeekFrom::Start(bytes(from)))?;
    let mut file = file.take(bytes(seconds));
    let mut output = std::io::BufWriter::new(std::fs::File::create(output)?);

    let mut tuner = Tuner::new(rate, offset, RATE);
    let mut block = vec![0; format.bits() * 65_536];
    let mut samples: Vec<C32> = Vec::new();
    let mut ready: Vec<C32> = Vec::new();
    let mut sigma = None;
    loop {
        let mut filled = 0;
        while filled < block.len() {
            match file.read(&mut block[filled..])? {
                0 => break,
                n => filled += n,
            }
        }
        if filled == 0 {
            break;
        }
        samples.clear();
        format.decode(&block[..filled], &mut samples);
        tuner.process(&samples, &mut ready);
        let sigma = *sigma.get_or_insert_with(|| {
            let power: f32 = ready.iter().map(|s| s.power()).sum();
            (power / ready.len() as f32 / 2.0).sqrt()
        });
        let whole = ready.len() & !1;
        output.write_all(&pack2(&ready[..whole], sigma))?;
        ready.drain(..whole);
    }
    Ok(())
}
