//! Reads printed tablature (text or engraved) straight from the content of a PDF.
//!
//! Port of the PDF-to-GP5 converter by F100Pilot (MIT, see `licenses/PDF-to-GP5.txt`) from
//! Python to Rust: positions of characters and lines come from PDFium, then
//! `text_tab` / `engraved` find the tab systems, `rhythm` lays them out in bars and `gp5`
//! writes the file. Lengths are PDF points, measured from the top left corner of the page.
pub mod annotations;
pub mod bar_signs;
pub mod common;
pub mod convert;
pub mod engraved;
pub mod gp5;
pub mod metadata;
pub mod model;
pub mod notation;
pub mod reader;
pub mod rhythm;
pub mod rhythm_marks;
pub mod text_tab;
pub mod tunings;
