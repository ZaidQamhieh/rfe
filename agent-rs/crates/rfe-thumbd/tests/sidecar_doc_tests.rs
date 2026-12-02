//! The limits in protocol/sidecar.md are shared with the Go agent, which enforces the same values. Each documented
//! value must still appear in the doc, and the Rust constant that implements it must equal it.

use rfe_proto::MAX_FRAME_BYTES;
use rfe_thumbd::decode::MAX_PIXELS;
use rfe_thumbd::render::JPEG_QUALITY;

const DOC: &str = include_str!("../../../../protocol/sidecar.md");

#[test]
fn frame_cap_matches_the_documented_160_mib() {
    assert!(
        DOC.contains("longer than 160 MiB"),
        "sidecar.md no longer documents the 160 MiB frame cap"
    );
    assert_eq!(MAX_FRAME_BYTES, 160 << 20);
}

#[test]
fn jpeg_quality_matches_the_documented_80() {
    assert!(
        DOC.contains("the JPEG quality is 80"),
        "sidecar.md no longer documents JPEG quality 80"
    );
    assert_eq!(JPEG_QUALITY, 80);
}

#[test]
fn pixel_budget_matches_the_documented_40_megapixels() {
    assert!(
        DOC.contains("over 40 megapixels"),
        "sidecar.md no longer documents the 40 megapixel budget"
    );
    assert_eq!(MAX_PIXELS, 40_000_000);
}
