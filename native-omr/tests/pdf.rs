//! PDF pages rendered like homr (pypdfium2 at 300 dpi, then autocrop); needs
//! LOOPSTUDIO_PDFIUM (pdfium.dll / libpdfium.so, e.g. from the pypdfium2 package).

use std::path::Path;

#[test]
fn pdf_pages_match_homr() {
    let Ok(library) = std::env::var("LOOPSTUDIO_PDFIUM") else {
        eprintln!("LOOPSTUDIO_PDFIUM not set, skipping");
        return;
    };
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let pages =
        loopstudio_omr::pdf::render_pages(Path::new(&library), &fixtures.join("tab.pdf"), 300.)
            .unwrap();
    assert_eq!(pages.len(), 1);
    // homr writes the page with cv2.imwrite (BGR); image reads it as RGB, BgrImage keeps BGR order
    let want = loopstudio_omr::cv::read_bgr(&fixtures.join("tab.pdf.png")).unwrap();
    assert_eq!(pages[0].dimensions(), want.dimensions());
    let off = pages[0]
        .pixels()
        .zip(want.pixels())
        .filter(|(a, b)| a != b)
        .count();
    assert_eq!(off, 0, "{off} pixels differ");
}
