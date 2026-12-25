//! Tablature from a PDF or a picture: printed pages by their content, scanned ones by sight.
use crate::{
    document,
    pdf::{
        convert::{self, Converted, Options, Parsed},
        engraved,
        metadata::{self, Metadata},
        model::{Source, TabSystem},
        reader::{self, Page},
    },
    picture::{self, Picture, ops},
    recognition::{self, Ocr},
};
use anyhow::{Context, Result, ensure};
use image::GrayImage;
use pdfium_render::prelude::*;
use std::path::Path;

const MAX_PAGES: usize = 15;
const MAX_PICTURES: usize = 8;

/// Reads a file; `progress` gets a percentage.
pub fn read(
    runtime: &Path,
    source: &Path,
    options: &Options,
    progress: impl FnMut(u32),
) -> Result<Converted> {
    let mut parsed = if std::fs::read(source)?.starts_with(b"%PDF-") {
        read_pdf(runtime, source, progress)?
    } else {
        read_image(source, &mut ocr(runtime)?)?
    };
    if parsed.systems.iter().any(|s| s.source == Source::Image) {
        parsed.warnings.insert(0, crate::tr!(
            "Tablature read from a picture: please check the notes. The rhythm comes from the drawn stems, beams and rests; without them it is estimated from the note spacing. Check playing techniques too.",
            "Tabulatur aus einem Bild gelesen: Bitte die Noten prüfen. Der Rhythmus stammt aus den gezeichneten Notenhälsen, Balken und Pausen; ohne sie ist er aus den Notenabständen geschätzt. Auch die Spieltechniken prüfen."
        ).into());
    }
    convert::convert(parsed, options)
}
fn ocr(runtime: &Path) -> Result<Ocr> {
    Ocr::new(&recognition::environment(runtime)?, runtime)
}

fn systems(page: &Page) -> Vec<TabSystem> {
    engraved::extract(page, Source::Image)
}
fn read_image(path: &Path, ocr: &mut Ocr) -> Result<Parsed> {
    let gray = picture::to_gray(&document::load_image(path)?);
    let has_notes = |picture: &Picture| {
        let found = systems(&picture.page);
        found.iter().any(|system| !system.events.is_empty())
    };
    let mut read = picture::read_image(&gray, ocr)?;
    if !has_notes(&read) {
        // Tight crops of a video can cut off the margin needed to find the string lines.
        let margin = (gray.height() / 8).clamp(24, 64) as i32;
        let wider = picture::read_image(&ops::bordered(&gray, margin), ocr)?;
        if has_notes(&wider) {
            read = wider;
        }
    }
    Ok(Parsed {
        systems: systems(&read.page),
        metadata: read
            .heading
            .map(|heading| metadata::detect(&heading, &reader::DocumentInfo::default()))
            .unwrap_or_default(),
        warnings: vec![],
    })
}
fn read_pdf(runtime: &Path, path: &Path, mut progress: impl FnMut(u32)) -> Result<Parsed> {
    let pdfium = document::pdfium(runtime)?;
    let document = pdfium.load_pdf_from_file(path, None).context(crate::tr!(
        "The PDF could not be opened (damaged or protected by a password).",
        "Das PDF konnte nicht geöffnet werden (beschädigt oder mit Passwort geschützt)."
    ))?;
    let (pages, info) = reader::read_document(&document, MAX_PAGES)?;
    let (mut parsed, pictures) = convert::parse(&pages, &info);
    if pictures.is_empty() {
        return Ok(parsed);
    }
    ensure!(
        pictures.len() <= MAX_PICTURES,
        "{}",
        crate::trf!(
            "At most 8 PDF image pages per job.",
            "Maximal 8 PDF-Bildseiten pro Auftrag."
        )
    );
    let mut ocr = ocr(runtime)?;
    let count = pictures.len();
    for (done, index) in pictures.into_iter().enumerate() {
        progress(20 + (done * 65 / count) as u32);
        let page = document.pages().get(index as PdfPageIndex)?;
        let size = (
            f64::from(page.width().value),
            f64::from(page.height().value),
        );
        let ratio = size.0 / size.1;
        ensure!(
            ratio.is_finite() && (0.01..100.).contains(&ratio),
            "{}",
            crate::trf!("Invalid PDF page size.", "Ungültige PDF-Seitengröße.")
        );
        let render = |scale: f64| -> Result<GrayImage> {
            let config = PdfRenderConfig::new().scale_page_by_factor(scale as f32);
            let bitmap = page.render_with_config(&config)?;
            Ok(picture::to_gray(&bitmap.as_image()))
        };
        let read = picture::read(render, size, index + 1, index == 0, &mut ocr)?;
        parsed.systems.extend(systems(&read.page));
        if let Some(heading) = &read.heading {
            // The file's properties count last: for a printed web page they name the page.
            let printed = metadata::detect(&pages[0], &reader::DocumentInfo::default());
            parsed.metadata = fill_in(printed, metadata::detect(heading, &info));
        }
    }
    parsed.systems.sort_by_key(|system| system.page);
    Ok(parsed)
}

/// Fills the gaps of what is printed as text with what was read in the picture.
fn fill_in(printed: Metadata, read: Metadata) -> Metadata {
    // A title without spaces ("YoureAGod") takes those of the picture.
    let text = |printed: Option<String>, read: Option<String>| match (printed, read) {
        (Some(a), Some(b)) => {
            let letters = |s: &str| s.replace(' ', "").to_lowercase();
            let spaces = |s: &str| s.matches(' ').count();
            let better = letters(&a) == letters(&b) && spaces(&b) > spaces(&a);
            Some(if better { b } else { a })
        }
        (a, b) => a.or(b),
    };
    Metadata {
        title: text(printed.title, read.title),
        artist: text(printed.artist, read.artist),
        tempo: printed.tempo.or(read.tempo),
        time_signature: printed.time_signature.or(read.time_signature),
        tuning_labels: if printed.tuning_labels.is_empty() {
            read.tuning_labels
        } else {
            printed.tuning_labels
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn the_picture_fills_gaps_and_spaces() {
        let named = |title: &str| Metadata {
            title: Some(title.to_owned()),
            ..Metadata::default()
        };
        let read = Metadata {
            tempo: Some(97),
            ..named("Youre A God")
        };
        let filled = fill_in(named("YoureAGod"), read);
        assert_eq!(filled.title.as_deref(), Some("Youre A God"));
        assert_eq!(filled.tempo, Some(97));
        let other = fill_in(named("Printed"), named("Read"));
        assert_eq!(other.title.as_deref(), Some("Printed"));
    }
}
