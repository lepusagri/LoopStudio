//! homr's `detect_staffs_in_image` and the staff part of `process_image`: from the segmentation
//! to the staff images the transformer reads.

use crate::boxes::{self, Masks};
use crate::geometry::Rng;
use crate::preprocess::Prepared;
use crate::staff_image::{self, StaffImage};
use crate::symbols::Symbol;
use crate::transformer::Transformer;
use crate::{cv, musicxml, noise, notes, np, score, staff, systems};
use anyhow::{Result, bail};
use image::{GrayImage, Luma};

/// A staff image with its place on the page.
pub struct ReadStaff {
    pub system: usize,
    pub voice: usize,
    pub is_grandstaff: bool,
    pub image: StaffImage,
}

pub struct Page {
    /// Staffs in reading order (voice by voice, system by system).
    pub staffs: Vec<ReadStaff>,
    /// Number of systems and the staffs per system after the repair.
    pub systems: Vec<Vec<bool>>,
    /// Part (voice) of each staff per system, see `staff_image::reading_plan`.
    pub parts: Vec<Vec<usize>>,
}

fn class_mask(classes: &GrayImage, class: u8) -> GrayImage {
    GrayImage::from_fn(classes.width(), classes.height(), |x, y| {
        Luma([(classes.get_pixel(x, y)[0] == class) as u8])
    })
}

/// Runs homr's steps after the segmentation. `preprocessed` is the contrast-adjusted page,
/// `classes` the segmentation (0 background, 1 stems/rests, 2 noteheads, 3 clefs/keys, 4 staff,
/// 5 symbols).
pub fn read_page(preprocessed: &GrayImage, classes: &GrayImage) -> Result<Page> {
    let mut staff_mask = class_mask(classes, 4);
    let mut notehead = class_mask(classes, 2);
    let mut clefs_keys = class_mask(classes, 3);
    let mut stems_rest = class_mask(classes, 1);
    let mut symbols_mask = class_mask(classes, 5);
    let mut page = preprocessed.clone();
    if let Some(mask) = noise::noise_mask(&staff_mask) {
        for image in [
            &mut staff_mask,
            &mut notehead,
            &mut clefs_keys,
            &mut stems_rest,
            &mut symbols_mask,
            &mut page,
        ] {
            *image = noise::apply_mask(image, &mask);
        }
    }
    // make_lines_stronger(staff, (1, 2))
    let staff_mask = cv::dilate_rect(&staff_mask, 1, 2);
    let masks = Masks {
        staff: staff_mask,
        notehead: notehead.clone(),
        clefs_keys,
        stems_rest,
    };
    // homr's process starts with OpenCV's random generator in its initial state.
    let mut rng = Rng::default();
    let symbols = boxes::predict_symbols(&masks, &mut rng);
    let fragments = boxes::break_wide_fragments(&symbols.staff_fragments, 100.);
    let with_stems = notes::combine_noteheads_with_stems(&symbols.noteheads, &symbols.stems_rest);
    let unit = if with_stems.is_empty() {
        let anchors = staff::find_staff_anchors(&fragments, &symbols.clefs_keys, true);
        if anchors.is_empty() {
            bail!("No noteheads or clefs found");
        }
        np::median(
            &anchors
                .iter()
                .map(|a| a.average_unit_size)
                .collect::<Vec<_>>(),
        )
    } else {
        np::median(
            &with_stems
                .iter()
                .map(|n| n.notehead.rect.height)
                .collect::<Vec<_>>(),
        )
    };
    let heads: Vec<_> = with_stems.iter().map(|n| n.notehead.clone()).collect();
    let stems: Vec<_> = with_stems.iter().filter_map(|n| n.stem.clone()).collect();
    let candidates: Vec<_> = symbols
        .bar_lines
        .iter()
        .filter(|l| !l.overlaps_any(&heads) && !l.overlaps_any(&stems))
        .cloned()
        .collect();
    let bar_lines = notes::detect_bar_lines(&candidates, unit);
    let staffs = staff::detect_staff(
        &masks.staff,
        &fragments,
        &symbols.clefs_keys,
        &bar_lines,
        &symbols_mask,
    );
    if staffs.is_empty() {
        bail!("No staffs found");
    }
    let brace_dot =
        systems::brace_dot_boxes(&systems::brace_dot_image(&symbols_mask, &masks.staff));
    let found = systems::find_systems(&staffs, &brace_dot);
    let repaired = systems::repair_systems(found);
    let regions = staff_image::StaffRegions::new(&repaired);
    let (rows, parts) = staff_image::reading_plan(&repaired);
    let read = staff_image::staff_jobs(&rows, &parts)
        .into_iter()
        .map(|job| ReadStaff {
            system: job.system,
            voice: job.voice,
            is_grandstaff: job.staff.is_grandstaff,
            image: staff_image::prepare_staff_image(job.staff, &page, &regions),
        })
        .collect();
    Ok(Page {
        staffs: read,
        systems: rows.iter().map(|r| r.layout()).collect(),
        parts,
    })
}

/// homr's `to_input_image`: from the preprocessed page back to the input image.
pub fn to_input(prepared: &Prepared) -> impl Fn((f64, f64)) -> (f64, f64) + use<> {
    let scale_x = prepared.preprocessed.width() as f64 / prepared.cropped.0 as f64;
    let scale_y = prepared.preprocessed.height() as f64 / prepared.cropped.1 as f64;
    let (ox, oy) = (prepared.offset.0 as f64, prepared.offset.1 as f64);
    move |(x, y)| (x / scale_x + ox, y / scale_y + oy)
}

/// The voices of a page from the transformer's symbols per staff (in `page.staffs` order),
/// with the positions on the input image.
pub fn voices_of(
    page: &Page,
    mut read: Vec<Vec<Symbol>>,
    to_input: &dyn Fn((f64, f64)) -> (f64, f64),
) -> Vec<Vec<Symbol>> {
    for (staff, symbols) in page.staffs.iter().zip(read.iter_mut()) {
        score::locate(symbols, &staff.image.to_page, to_input);
    }
    score::voices(page, read)
}

/// Everything after the segmentation: staffs, transformer and the MusicXML tree (homr's
/// `process_image` without the title). `progress` gets homr's log lines.
pub fn transcribe(
    prepared: &Prepared,
    classes: &GrayImage,
    transformer: &mut Transformer,
    args: &musicxml::Arguments,
    progress: &mut dyn FnMut(&str) -> Result<()>,
) -> Result<(crate::xml::Doc, crate::xml::Id)> {
    let page = read_page(&prepared.preprocessed, classes)?;
    progress(&format!("Found {} staffs", page.staffs.len()))?;
    let mut read = Vec::with_capacity(page.staffs.len());
    for (i, s) in page.staffs.iter().enumerate() {
        progress(&format!("Running TrOmr inference on staff image {i}"))?;
        read.push(transformer.read_staff(&s.image.image, s.is_grandstaff)?);
    }
    let voices = voices_of(&page, read, &to_input(prepared));
    progress("Writing XML")?;
    Ok(musicxml::generate_doc(args, &voices, ""))
}
