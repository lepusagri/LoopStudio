//! homr's `note_detection.py`: noteheads with their stems.

use crate::boxes::SymbolBox;

/// homr's `NoteheadWithStem`.
#[derive(Clone, Debug)]
pub struct NoteheadWithStem {
    pub notehead: SymbolBox,
    pub stem: Option<SymbolBox>,
    /// `StemDirection.UP` when the stem is above the notehead.
    pub stem_up: Option<bool>,
}

/// `combine_noteheads_with_stems`: top to bottom, each notehead takes the first stem touching
/// it (enlarged by 15 pixels).
pub fn combine_noteheads_with_stems(
    noteheads: &[SymbolBox],
    stems: &[SymbolBox],
) -> Vec<NoteheadWithStem> {
    let mut sorted: Vec<&SymbolBox> = noteheads.iter().collect();
    sorted.sort_by(|a, b| a.rect.cy.total_cmp(&b.rect.cy));
    sorted
        .into_iter()
        .map(|notehead| {
            let thick = notehead.thicker(15.);
            match stems.iter().find(|s| s.is_overlapping(&thick)) {
                Some(stem) => NoteheadWithStem {
                    notehead: notehead.clone(),
                    stem: Some(stem.clone()),
                    stem_up: Some(stem.rect.cy < notehead.rect.cy),
                },
                None => NoteheadWithStem {
                    notehead: notehead.clone(),
                    stem: None,
                    stem_up: None,
                },
            }
        })
        .collect()
}

/// `detect_bar_lines`: bar line candidates that are tall and thin enough.
pub fn detect_bar_lines(candidates: &[SymbolBox], unit_size: f64) -> Vec<SymbolBox> {
    candidates
        .iter()
        .filter(|b| b.rect.height >= 3. * unit_size && b.rect.width <= 2. * unit_size)
        .cloned()
        .collect()
}
