use anyhow::{Context, Result, ensure};
use image::{DynamicImage, ImageDecoder, ImageReader, Rgb, RgbImage};
use pdfium_render::prelude::*;
use std::path::{Path, PathBuf};

pub const MAX_PIXELS: u64 = 20_000_000;
pub fn load_image(path: &Path) -> Result<DynamicImage> {
    let mut reader = ImageReader::open(path)?.with_guessed_format()?;
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(MAX_PIXELS * 8);
    reader.limits(limits);
    let (w, h) = ImageReader::open(path)?
        .with_guessed_format()?
        .into_dimensions()?;
    ensure!(
        w > 0 && h > 0 && u64::from(w) * u64::from(h) <= MAX_PIXELS,
        "{}",
        crate::trf!(
            "The image exceeds 20 megapixels.",
            "Das Bild überschreitet 20 Megapixel."
        )
    );
    // Phones store photos lying on their side, with a note on how to turn them.
    let mut decoder = reader.into_decoder()?;
    let orientation = decoder.orientation()?;
    let mut image = DynamicImage::from_decoder(decoder)?;
    image.apply_orientation(orientation);
    // Composite transparency onto white rather than interpreting it as black.
    let rgba = image.to_rgba8();
    Ok(DynamicImage::ImageRgb8(RgbImage::from_fn(
        rgba.width(),
        rgba.height(),
        |x, y| {
            let p = rgba.get_pixel(x, y);
            let a = p[3] as u32;
            Rgb(std::array::from_fn(|c| {
                ((p[c] as u32 * a + 255 * (255 - a)) / 255) as u8
            }))
        },
    )))
}
pub fn pdfium(runtime: &Path) -> Result<Pdfium> {
    Ok(Pdfium::new(
        Pdfium::bind_to_library(
            runtime
                .join("runtime")
                .join(crate::platform_paths::library("pdfium")),
        )
        .context(crate::tr!(
            "PDFium missing. Run setup-tab-tools.ps1.",
            "PDFium fehlt. setup-tab-tools.ps1 ausführen."
        ))?,
    ))
}
pub fn compose(runtime: &Path, paths: &[PathBuf], output: &Path) -> Result<()> {
    ensure!(
        (1..=8).contains(&paths.len()),
        "{}",
        crate::trf!(
            "Please choose 1 to 8 image clips.",
            "Bitte 1 bis 8 Bildausschnitte wählen."
        )
    );
    let mut images = Vec::new();
    let (mut width, mut height) = (0u32, 60u32);
    for path in paths {
        let image = load_image(path)?.to_rgb8();
        width = width.max(
            image
                .width()
                .checked_add(80)
                .context(crate::tr!("Image too wide", "Bild zu breit"))?,
        );
        height = height
            .checked_add(image.height() + 60)
            .context(crate::tr!("Image too tall", "Bild zu hoch"))?;
        images.push(image);
    }
    ensure!(
        u64::from(width) * u64::from(height) <= MAX_PIXELS,
        "{}",
        crate::trf!(
            "The combined PDF page is too large (at most 20 megapixels).",
            "Die zusammengesetzte PDF-Seite ist zu groß (maximal 20 Megapixel)."
        )
    );
    let mut page_image = RgbImage::from_pixel(width, height, Rgb([255; 3]));
    let mut y = 60;
    for image in images {
        image::imageops::replace(&mut page_image, &image, 40, y as i64);
        y += image.height() + 60;
    }
    let pdfium = pdfium(runtime)?;
    let mut document = pdfium.create_new_pdf()?;
    let (w, h) = (
        PdfPoints::new(width as f32 * 72. / 150.),
        PdfPoints::new(height as f32 * 72. / 150.),
    );
    let image =
        PdfPageImageObject::new_with_size(&document, &DynamicImage::ImageRgb8(page_image), w, h)?;
    {
        let mut page = document
            .pages_mut()
            .create_page_at_end(PdfPagePaperSize::new_custom(w, h))?;
        page.objects_mut().add_image_object(image)?;
    }
    document.save_to_file(output)?;
    Ok(())
}
