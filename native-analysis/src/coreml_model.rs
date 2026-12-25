//! Adapts the Demucs model to CoreML.
//!
//! CoreML (macOS 15, ML Program) computes the two transposed convolutions of the inverse Fourier
//! transform wrongly, which ruins all stems; every other operation agrees with the processor.
//! ONNX Runtime leaves transposed convolutions with an explicit `output_shape` to the processor.
//! So these two get the output length they have anyway: the result stays the same.
use anyhow::{Context, Result, ensure};

const NODES: &[u8] = b"/real_istft/ConvTranspose";
/// 340 spectrum frames, 1024 samples apart, each 4096 samples long.
const OUTPUT_LENGTH: u64 = 339 * 1024 + 4096;

// Field numbers in onnx.proto.
const MODEL_GRAPH: u64 = 7;
const GRAPH_NODE: u64 = 1;
const NODE_NAME: u64 = 3;
const NODE_ATTRIBUTE: u64 = 5;
const ATTRIBUTE_NAME: u64 = 1;
const ATTRIBUTE_INTS: u64 = 8;
const ATTRIBUTE_TYPE: u64 = 20;
const TYPE_INTS: u64 = 7;

pub fn adapt(model: &[u8]) -> Result<Vec<u8>> {
    let mut changed = 0;
    let mut adapted = Vec::with_capacity(model.len() + 256);
    for field in fields(model) {
        let field = field?;
        if field.number != MODEL_GRAPH {
            adapted.extend_from_slice(field.raw);
            continue;
        }
        let graph = field.message.context("Invalid ONNX graph")?;
        let mut nodes = Vec::with_capacity(graph.len() + 256);
        for field in fields(graph) {
            let field = field?;
            match field.message {
                Some(node) if field.number == GRAPH_NODE && is_affected(node)? => {
                    let mut node = node.to_vec();
                    put_message(&mut node, NODE_ATTRIBUTE, &output_shape());
                    put_message(&mut nodes, GRAPH_NODE, &node);
                    changed += 1;
                }
                _ => nodes.extend_from_slice(field.raw),
            }
        }
        put_message(&mut adapted, MODEL_GRAPH, &nodes);
    }
    ensure!(
        changed == 2,
        "Unexpected Demucs model: {changed} inverse transforms instead of 2"
    );
    Ok(adapted)
}

fn is_affected(node: &[u8]) -> Result<bool> {
    for field in fields(node) {
        let field = field?;
        if field.number == NODE_NAME {
            return Ok(field.message.is_some_and(|name| name.starts_with(NODES)));
        }
    }
    Ok(false)
}

fn output_shape() -> Vec<u8> {
    let mut attribute = Vec::new();
    put_message(&mut attribute, ATTRIBUTE_NAME, b"output_shape");
    for (field, value) in [(ATTRIBUTE_INTS, OUTPUT_LENGTH), (ATTRIBUTE_TYPE, TYPE_INTS)] {
        put_varint(&mut attribute, field << 3);
        put_varint(&mut attribute, value);
    }
    attribute
}

/// One field of a protobuf message; `message` is the content of a length-delimited field.
struct Field<'a> {
    number: u64,
    raw: &'a [u8],
    message: Option<&'a [u8]>,
}

fn fields(mut rest: &[u8]) -> impl Iterator<Item = Result<Field<'_>>> {
    std::iter::from_fn(move || {
        if rest.is_empty() {
            return None;
        }
        let field = next_field(rest).context("Damaged ONNX model");
        rest = field.as_ref().map_or(&[], |f| &rest[f.raw.len()..]);
        Some(field)
    })
}

fn next_field(data: &[u8]) -> Option<Field<'_>> {
    let mut position = 0;
    let key = varint(data, &mut position)?;
    let mut message = None;
    let end = match key & 7 {
        0 => {
            varint(data, &mut position)?;
            position
        }
        1 => position + 8,
        2 => {
            let length = usize::try_from(varint(data, &mut position)?).ok()?;
            let end = position.checked_add(length)?;
            message = Some(data.get(position..end)?);
            end
        }
        5 => position + 4,
        _ => return None,
    };
    Some(Field {
        number: key >> 3,
        raw: data.get(..end)?,
        message,
    })
}

fn varint(data: &[u8], position: &mut usize) -> Option<u64> {
    let mut value = 0;
    for shift in (0..64).step_by(7) {
        let byte = *data.get(*position)?;
        *position += 1;
        value |= u64::from(byte & 0x7f) << shift;
        if byte < 0x80 {
            return Some(value);
        }
    }
    None
}

fn put_varint(output: &mut Vec<u8>, mut value: u64) {
    while value >= 0x80 {
        output.push(value as u8 | 0x80);
        value >>= 7;
    }
    output.push(value as u8);
}

fn put_message(output: &mut Vec<u8>, field: u64, content: &[u8]) {
    put_varint(output, field << 3 | 2);
    put_varint(output, content.len() as u64);
    output.extend_from_slice(content);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn model(names: &[&str]) -> Vec<u8> {
        let mut graph = Vec::new();
        for name in names {
            let mut node = Vec::new();
            put_message(&mut node, NODE_NAME, name.as_bytes());
            put_message(&mut graph, GRAPH_NODE, &node);
        }
        put_message(&mut graph, 2, b"graph name");
        let mut model = vec![0x08, 0x08]; // ir_version 8
        put_message(&mut model, MODEL_GRAPH, &graph);
        model
    }

    #[test]
    fn only_the_inverse_transform_gets_an_output_shape() {
        let names = [
            "/decoder.0/conv_tr/ConvTranspose",
            "/real_istft/ConvTranspose",
            "/real_istft/ConvTranspose_1",
        ];
        let adapted = adapt(&model(&names)).unwrap();
        assert_eq!(adapted[..2], [0x08, 0x08]);
        let graph = fields(&adapted).nth(1).unwrap().unwrap().message.unwrap();
        let nodes = fields(graph)
            .map(|f| f.unwrap())
            .filter(|f| f.number == GRAPH_NODE)
            .map(|f| fields(f.message.unwrap()).count())
            .collect::<Vec<_>>();
        assert_eq!(nodes, [1, 2, 2]);
        assert!(adapted.windows(12).any(|w| w == b"output_shape"));
    }

    #[test]
    fn other_or_damaged_models_are_refused() {
        assert!(adapt(&model(&["/real_istft/ConvTranspose"])).is_err());
        let whole = model(&["/real_istft/ConvTranspose", "/real_istft/ConvTranspose_1"]);
        assert!(adapt(&whole[..whole.len() - 3]).is_err());
    }

    #[test]
    #[ignore = "Requires the Demucs model and ONNX Runtime in LOOPSTUDIO_TEST_RUNTIME"]
    fn the_adapted_model_gives_the_same_stems() {
        use crate::separation::{SEGMENT, infer};
        let home = std::path::PathBuf::from(std::env::var("LOOPSTUDIO_TEST_RUNTIME").unwrap());
        let model = std::fs::read(home.join("models/htdemucs_6s.onnx")).unwrap();
        let environment = ort::init_from(crate::inference::Device::Cpu.runtime(&home))
            .unwrap()
            .build()
            .unwrap();
        let input = (0..2 * SEGMENT)
            .map(|i| (i as f32 * 0.03).sin() * 0.3)
            .collect::<Vec<_>>();
        let stems = |model: &[u8]| {
            let mut session = ort::session::Session::builder(&environment)
                .unwrap()
                .commit_from_memory(model)
                .unwrap();
            infer(&mut session, &input).unwrap()
        };
        let adapted = stems(&adapt(&model).unwrap());
        for (a, b) in stems(&model).iter().zip(&adapted) {
            assert!((a - b).abs() < 1e-4, "{a} {b}");
        }
    }
}
