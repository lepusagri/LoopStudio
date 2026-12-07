//! JackTrip's UDP audio packets (the DEFAULT header), as documented in
//! https://jacktrip.github.io/jacktrip/Documentation/NetworkProtocol/
//!
//! A packet is a 16-byte header (little-endian, as JackTrip copies its struct) followed by one
//! period of audio, planar: all samples of channel 0, then channel 1, and so on.

pub const HEADER: usize = 16;
/// JackTrip's default UDP port.
pub const DEFAULT_PORT: u16 = 4464;
/// The stop datagram: 63 bytes, all 0xFF.
pub const STOP: [u8; 63] = [0xFF; 63];

/// `AudioInterface::samplingRateT`: the header carries the index, not the rate.
const RATES: [u32; 7] = [22050, 32000, 44100, 48000, 88200, 96000, 192000];

pub fn rate_code(rate: u32) -> Option<u8> {
    RATES.iter().position(|r| *r == rate).map(|i| i as u8)
}

pub fn rate_of(code: u8) -> Option<u32> {
    RATES.get(code as usize).copied()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Header {
    /// Microseconds since the Unix epoch.
    pub timestamp: u64,
    pub seq: u16,
    /// Frames per channel in this packet.
    pub frames: u16,
    pub rate_code: u8,
    pub bits: u8,
    /// The sender's output channels (what it wants to receive).
    pub incoming: u8,
    /// The channels in the payload; 0: as many as `incoming`, 0xFF: none.
    pub outgoing: u8,
}

impl Header {
    pub fn write(&self, out: &mut Vec<u8>) {
        out.extend_from_slice(&self.timestamp.to_le_bytes());
        out.extend_from_slice(&self.seq.to_le_bytes());
        out.extend_from_slice(&self.frames.to_le_bytes());
        out.extend_from_slice(&[self.rate_code, self.bits, self.incoming, self.outgoing]);
    }

    pub fn read(bytes: &[u8]) -> Option<Header> {
        let b = bytes.get(..HEADER)?;
        Some(Header {
            timestamp: u64::from_le_bytes(b[0..8].try_into().ok()?),
            seq: u16::from_le_bytes([b[8], b[9]]),
            frames: u16::from_le_bytes([b[10], b[11]]),
            rate_code: b[12],
            bits: b[13],
            incoming: b[14],
            outgoing: b[15],
        })
    }

    /// The channels in the payload, as the header announces them.
    pub fn payload_channels(&self) -> usize {
        match self.outgoing {
            0 => self.incoming as usize,
            0xFF => 0,
            n => n as usize,
        }
    }
}

pub fn bytes_per_sample(bits: u8) -> Option<usize> {
    match bits {
        8 => Some(1),
        16 => Some(2),
        32 => Some(4),
        // JackTrip's 24-bit format is its own (16 + 8 bits); not supported here.
        _ => None,
    }
}

fn encode_sample(value: f32, bits: u8, out: &mut Vec<u8>) {
    let value = value.clamp(-1.0, 1.0);
    match bits {
        8 => out.push(((value * 128.0).floor().clamp(-128.0, 127.0) as i8) as u8),
        16 => out.extend_from_slice(
            &((value * 32768.0).floor().clamp(-32768.0, 32767.0) as i16).to_le_bytes(),
        ),
        _ => out.extend_from_slice(&value.to_le_bytes()),
    }
}

fn decode_sample(bytes: &[u8], bits: u8) -> f32 {
    match bits {
        8 => bytes[0] as i8 as f32 / 128.0,
        16 => i16::from_le_bytes([bytes[0], bytes[1]]) as f32 / 32768.0,
        _ => f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]),
    }
}

/// Appends a packet for `interleaved` (`channels` per frame) to `out`.
pub fn encode(header: &Header, interleaved: &[f32], channels: usize, out: &mut Vec<u8>) {
    out.clear();
    header.write(out);
    let frames = interleaved.len() / channels.max(1);
    for c in 0..channels {
        for n in 0..frames {
            encode_sample(interleaved[n * channels + c], header.bits, out);
        }
    }
}

#[derive(Debug, PartialEq)]
pub enum Packet {
    Stop,
    Audio {
        header: Header,
        /// Channels in the payload.
        channels: usize,
    },
}

#[derive(Debug, PartialEq, Eq)]
pub enum PacketError {
    TooShort,
    UnsupportedBits(u8),
}

/// What `datagram` is. With redundancy a datagram holds several packets, the newest first;
/// only that one is used.
pub fn parse(datagram: &[u8]) -> Result<Packet, PacketError> {
    if datagram == STOP {
        return Ok(Packet::Stop);
    }
    let header = Header::read(datagram).ok_or(PacketError::TooShort)?;
    let size = bytes_per_sample(header.bits).ok_or(PacketError::UnsupportedBits(header.bits))?;
    let frames = header.frames as usize;
    if frames == 0 {
        return Err(PacketError::TooShort);
    }
    let payload = datagram.len() - HEADER;
    let mut channels = header.payload_channels();
    if HEADER + frames * channels * size > datagram.len() {
        // Trust the size over the header.
        channels = payload / (frames * size);
    }
    Ok(Packet::Audio { header, channels })
}

/// The audio of a packet `parse` accepted, as `out_channels` interleaved: a mono packet goes to
/// every channel, extra channels are dropped. Returns the frames written to `out`.
pub fn decode(
    datagram: &[u8],
    header: &Header,
    channels: usize,
    out_channels: usize,
    out: &mut Vec<f32>,
) -> usize {
    let frames = header.frames as usize;
    let size = bytes_per_sample(header.bits).unwrap_or(4);
    out.clear();
    out.resize(frames * out_channels, 0.0);
    if channels == 0 {
        return frames;
    }
    let payload = &datagram[HEADER..];
    for o in 0..out_channels {
        let c = if channels == 1 { 0 } else { o };
        if c >= channels {
            continue;
        }
        let plane = &payload[c * frames * size..(c + 1) * frames * size];
        for n in 0..frames {
            out[n * out_channels + o] =
                decode_sample(&plane[n * size..(n + 1) * size], header.bits);
        }
    }
    frames
}

/// Packets missing between `last` and `seq` (16-bit wrap): `Some(0)` in order, `None` for a
/// late or repeated packet or a jump too large to fill.
pub fn missing(last: u16, seq: u16) -> Option<u16> {
    let step = seq.wrapping_sub(last);
    match step {
        0 => None,
        1..=64 => Some(step - 1),
        _ if step > u16::MAX - 1024 => None,
        _ => Some(0),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn header(bits: u8, incoming: u8, outgoing: u8) -> Header {
        Header {
            timestamp: 1_700_000_000_000_000,
            seq: 7,
            frames: 4,
            rate_code: rate_code(48000).unwrap(),
            bits,
            incoming,
            outgoing,
        }
    }

    #[test]
    fn header_is_sixteen_little_endian_bytes() {
        let mut out = Vec::new();
        header(16, 2, 0).write(&mut out);
        assert_eq!(out.len(), HEADER);
        assert_eq!(&out[8..16], &[7, 0, 4, 0, 3, 16, 2, 0]);
        assert_eq!(Header::read(&out), Some(header(16, 2, 0)));
    }

    #[test]
    fn stereo_goes_planar_and_back() {
        let interleaved = [0.5, -0.5, 0.25, -0.25, 0.0, 0.75, -1.0, 1.0];
        for bits in [8, 16, 32] {
            let h = header(bits, 2, 0);
            let mut packet = Vec::new();
            encode(&h, &interleaved, 2, &mut packet);
            assert_eq!(
                packet.len(),
                HEADER + 4 * 2 * bytes_per_sample(bits).unwrap()
            );
            let Ok(Packet::Audio {
                header: got,
                channels,
            }) = parse(&packet)
            else {
                panic!("not audio");
            };
            assert_eq!((got, channels), (h, 2));
            let mut out = Vec::new();
            assert_eq!(decode(&packet, &got, channels, 2, &mut out), 4);
            let tolerance = if bits == 8 { 1.0 / 64.0 } else { 1.0 / 16384.0 };
            for (a, b) in out.iter().zip(interleaved) {
                assert!((a - b).abs() <= tolerance, "{bits} bit: {a} vs {b}");
            }
        }
        // Planar on the wire: the first channel's samples come first.
        let mut packet = Vec::new();
        encode(&header(16, 2, 0), &interleaved, 2, &mut packet);
        let first = i16::from_le_bytes([packet[HEADER + 2], packet[HEADER + 3]]);
        assert_eq!(first, (0.25f32 * 32768.0) as i16);
    }

    #[test]
    fn mono_is_heard_on_both_sides() {
        let h = header(16, 1, 0);
        let mut packet = Vec::new();
        encode(&h, &[0.5, 0.25, 0.0, -0.5], 1, &mut packet);
        let Ok(Packet::Audio {
            header: got,
            channels,
        }) = parse(&packet)
        else {
            panic!("not audio");
        };
        let mut out = Vec::new();
        decode(&packet, &got, channels, 2, &mut out);
        assert_eq!(&out[..4], &[0.5, 0.5, 0.25, 0.25]);
    }

    #[test]
    fn stop_and_redundant_and_odd_packets() {
        assert_eq!(parse(&STOP), Ok(Packet::Stop));
        assert_eq!(parse(&[0; 10]), Err(PacketError::TooShort));
        let mut packet = Vec::new();
        encode(&header(24, 2, 0), &[0.0; 8], 2, &mut packet);
        assert_eq!(parse(&packet), Err(PacketError::UnsupportedBits(24)));
        // Redundancy 2: two packets in one datagram, the newest first.
        let mut first = Vec::new();
        encode(&header(16, 2, 0), &[0.5; 8], 2, &mut first);
        let mut second = Vec::new();
        encode(&header(16, 2, 0), &[0.0; 8], 2, &mut second);
        first.extend_from_slice(&second);
        let Ok(Packet::Audio {
            header: got,
            channels,
        }) = parse(&first)
        else {
            panic!("not audio");
        };
        let mut out = Vec::new();
        decode(&first, &got, channels, 2, &mut out);
        assert!(out.iter().all(|s| *s == 0.5));
        // A header claiming more channels than the datagram holds.
        let mut short = Vec::new();
        encode(&header(16, 4, 0), &[0.0; 8], 2, &mut short);
        assert!(matches!(
            parse(&short),
            Ok(Packet::Audio { channels: 2, .. })
        ));
    }

    #[test]
    fn gaps_in_the_sequence() {
        assert_eq!(missing(5, 6), Some(0));
        assert_eq!(missing(5, 9), Some(3));
        assert_eq!(missing(u16::MAX, 1), Some(1));
        assert_eq!(missing(9, 5), None);
        assert_eq!(missing(5, 5), None);
        assert_eq!(missing(0, 5000), Some(0));
        assert_eq!(rate_of(3), Some(48000));
        assert_eq!(rate_code(44100), Some(2));
    }
}
