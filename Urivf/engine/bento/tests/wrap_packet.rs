// SPDX-License-Identifier: BSD-3-Clause
use urivf_taffy::packet::{layout_wrap, VERSION};

// Independent wire fixture. The numeric order here is also exercised by the TS client.
fn request() -> Vec<u8> {
    let mut bytes = Vec::new();
    for n in [VERSION, 120, 7] {
        bytes.extend(n.to_le_bytes());
    }
    for n in [0.0, 40.0, 0.0, f64::INFINITY] {
        bytes.extend(n.to_le_bytes());
    }
    for n in [1u32, 1, 0, 0, 0, 0] {
        bytes.extend(n.to_le_bytes());
    }
    for n in [2.0f64, 3.5] {
        bytes.extend(n.to_le_bytes());
    }
    bytes.extend(2u32.to_le_bytes());
    for n in [22.5f64, 6.0, 20.0, 8.0] {
        bytes.extend(n.to_le_bytes());
    }
    assert_eq!(bytes.len(), 120);
    bytes
}

#[test]
fn both_transports_use_the_same_little_endian_wrap_packet() {
    let input = request();
    let response = layout_wrap(&input).unwrap();
    let mut expected = Vec::new();
    for n in [VERSION, 68, 7] {
        expected.extend(n.to_le_bytes());
    }
    for n in [22.5f64, 17.5] {
        expected.extend(n.to_le_bytes());
    }
    expected.extend(0u32.to_le_bytes());
    expected.extend(2u32.to_le_bytes());
    for n in [0.0f64, 0.0, 2.5, 9.5] {
        expected.extend(n.to_le_bytes());
    }
    assert_eq!(response, expected);
}

#[test]
fn malformed_envelopes_and_lengths_are_rejected_before_layout() {
    let valid = request();
    assert!(layout_wrap(&valid[..valid.len() - 1]).is_err());
    for (offset, value) in [(0, !VERSION), (4, 8), (44, 9), (84, u32::MAX)] {
        let mut bytes = valid.clone();
        bytes[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
        assert!(layout_wrap(&bytes).is_err());
    }
    let mut bad = valid.clone();
    bad[12..20].copy_from_slice(&f64::NAN.to_le_bytes());
    assert!(layout_wrap(&bad).is_err());
}
