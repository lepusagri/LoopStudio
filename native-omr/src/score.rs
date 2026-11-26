//! The end of homr's `parse_staffs` and `process_image`: the symbols of every staff become one
//! voice per part (with measure rests where a part is hidden), cleaned up, and the MusicXML.

use crate::pipeline::Page;
use crate::symbols::{self, Symbol};
use std::collections::HashMap;

/// `_measure_rests_like`: one measure rest per measure of another staff's symbols.
fn measure_rests_like(symbols: &[Symbol], is_grandstaff: bool) -> Vec<Symbol> {
    let positions: &[&str] = if is_grandstaff {
        &["upper", "lower"]
    } else {
        &["upper"]
    };
    let mut result = Vec::new();
    let mut in_measure = false;
    for s in symbols {
        if (s.rhythm.starts_with("note") || s.rhythm.starts_with("rest")) && !in_measure {
            for (i, position) in positions.iter().enumerate() {
                if i > 0 {
                    result.push(Symbol::new("chord"));
                }
                result.push(Symbol::with_position("measureRest", position));
            }
            in_measure = true;
        } else if s.rhythm.contains("barline") || s.rhythm.contains("repeat") {
            result.push(Symbol::new(&s.rhythm));
            in_measure = false;
        }
    }
    result
}

/// `_clean_up_voice`.
pub fn clean_up_voice(symbols: Vec<Symbol>) -> Vec<Symbol> {
    symbols::restore_unmarked_triplets(symbols::remove_duplicated_symbols(symbols))
}

/// Builds the voices from the symbols the transformer read for each staff of `page` (in the
/// order of `page.staffs`). Staffs without symbols are skipped, as homr does.
pub fn voices(page: &Page, read: Vec<Vec<Symbol>>) -> Vec<Vec<Symbol>> {
    let number_of_voices = page.systems.iter().map(Vec::len).max().unwrap_or(0);
    let layout: Vec<bool> = page
        .systems
        .iter()
        .find(|l| l.len() == number_of_voices)
        .cloned()
        .unwrap_or_default();
    let mut results: HashMap<(usize, usize), Vec<Symbol>> = HashMap::new();
    for (staff, symbols) in page.staffs.iter().zip(read) {
        if !symbols.is_empty() {
            results.insert((staff.system, staff.voice), symbols);
        }
    }
    let mut voices = Vec::new();
    for voice in 0..number_of_voices {
        let mut result = Vec::new();
        for (index, slots) in page.parts.iter().enumerate() {
            let mut symbols = results.get(&(index, voice)).cloned();
            let shown: Vec<&Vec<Symbol>> = slots
                .iter()
                .filter_map(|v| results.get(&(index, *v)))
                .collect();
            if !slots.contains(&voice) && !shown.is_empty() {
                symbols = Some(measure_rests_like(
                    shown[0],
                    layout.get(voice).copied().unwrap_or(false),
                ));
            }
            let Some(symbols) = symbols else { continue };
            result.extend(symbols);
            result.push(Symbol::new("newline"));
        }
        voices.push(clean_up_voice(result));
    }
    voices
}

/// Fills `image_position` of the symbols of one staff from the transformer's attention:
/// `to_input` maps a point of the preprocessed page to the input image.
pub fn locate(
    symbols: &mut [Symbol],
    staff: &crate::staff_image::ToPage,
    to_input: &dyn Fn((f64, f64)) -> (f64, f64),
) {
    for s in symbols.iter_mut() {
        if s.rhythm.starts_with("chord") {
            continue;
        }
        let Some((x, y)) = s.attention else { continue };
        if x.is_nan() || y.is_nan() {
            continue;
        }
        s.image_position = Some(to_input(staff.map((x as f64, y as f64))));
    }
}
