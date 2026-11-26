//! homr's transformer (`transformer/staff2score.py`, `encoder_inference.py`,
//! `decoder_inference.py`): the encoder reads a 1280 x 256 staff image, the decoder writes one
//! symbol per step (rhythm, pitch, accidental, articulation, slur, staff position), greedily.

use anyhow::{Context, Result, anyhow};
use image::GrayImage;
use ort::{
    environment::Environment,
    session::{Session, SessionInputValue},
    value::Tensor,
};
use std::borrow::Cow;
use std::path::Path;
use std::sync::OnceLock;

/// File names of the fp32 models in the homr releases (homr uses them without a GPU).
pub const ENCODER: &str = "encoder_pytorch_model_509-2293bba14bfea47d9d28411339362af15fce4c31.onnx";
pub const DECODER: &str = "decoder_pytorch_model_509-2293bba14bfea47d9d28411339362af15fce4c31.onnx";

const MAX_SEQ_LEN: usize = 608;
const EOS: usize = 2;
const DEPTH: usize = 8;
const HEADS: usize = 8;
const HEAD_DIM: usize = 64;

/// homr's vocabularies, index to token (exported from homr 0.7.1).
pub struct Vocabulary {
    pub rhythm: Vec<String>,
    pub pitch: Vec<String>,
    pub lift: Vec<String>,
    pub articulation: Vec<String>,
    pub slur: Vec<String>,
    pub position: Vec<String>,
}

pub fn vocabulary() -> &'static Vocabulary {
    static VOCABULARY: OnceLock<Vocabulary> = OnceLock::new();
    VOCABULARY.get_or_init(|| {
        let data: serde_json::Value =
            serde_json::from_str(include_str!("vocabulary.json")).unwrap();
        let list = |key: &str| -> Vec<String> {
            data[key]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap().to_string())
                .collect()
        };
        Vocabulary {
            rhythm: list("rhythm"),
            pitch: list("pitch"),
            lift: list("lift"),
            articulation: list("articulation"),
            slur: list("slur"),
            position: list("position"),
        }
    })
}

/// homr's `EncodedSymbol` as the decoder writes it.
#[derive(Clone, Debug, PartialEq)]
pub struct Symbol {
    pub rhythm: String,
    pub pitch: String,
    pub lift: String,
    pub articulation: String,
    pub slur: String,
    pub position: String,
    /// Where the decoder looked (x, y on the staff image), homr's `coordinates`.
    pub attention: Option<(f32, f32)>,
}

impl Symbol {
    pub fn new(rhythm: &str) -> Self {
        Self {
            rhythm: rhythm.into(),
            pitch: ".".into(),
            lift: ".".into(),
            articulation: ".".into(),
            slur: ".".into(),
            position: ".".into(),
            attention: None,
        }
    }
}

fn load(environment: &Environment, path: &Path, threads: usize) -> Result<Session> {
    Session::builder(environment)?
        .with_intra_threads(threads)
        .map_err(|e| anyhow!(e.to_string()))?
        .commit_from_file(path)
        .with_context(|| {
            crate::trf!(
                "The model could not be loaded: {}",
                "Modell konnte nicht geladen werden: {}",
                path.display()
            )
        })
}

/// `np.argmax` over the last logits: the first of equal maxima.
fn argmax(values: &[f32]) -> usize {
    let mut best = 0;
    for (i, v) in values.iter().enumerate() {
        if *v > values[best] {
            best = i;
        }
    }
    best
}

pub struct Transformer {
    encoder: Session,
    decoder: Session,
}

impl Transformer {
    pub fn new(environment: &Environment, models: &Path, threads: usize) -> Result<Self> {
        Ok(Self {
            encoder: load(environment, &models.join(ENCODER), threads)?,
            decoder: load(environment, &models.join(DECODER), threads)?,
        })
    }

    /// `Staff2Score.predict(image)` followed by homr's filter for single staffs
    /// (`predict_best`: symbols of the lower staff are dropped unless it is a grand staff).
    pub fn read_staff(&mut self, image: &GrayImage, is_grandstaff: bool) -> Result<Vec<Symbol>> {
        let symbols = self.predict(image)?;
        Ok(if is_grandstaff {
            symbols
        } else {
            symbols
                .into_iter()
                .filter(|s| !s.position.starts_with("lower"))
                .collect()
        })
    }

    /// `Staff2Score.predict(image)`.
    pub fn predict(&mut self, image: &GrayImage) -> Result<Vec<Symbol>> {
        let (w, h) = (image.width() as usize, image.height() as usize);
        // ConvertToArray: (x / 255 - 0.7931) / 0.1738 in double, then float32.
        let input: Vec<f32> = image
            .pixels()
            .map(|p| ((p[0] as f64 / 255. - 0.7931) / 0.1738) as f32)
            .collect();
        let tensor = Tensor::from_array(([1usize, 1, h, w], input))?;
        let output = self.encoder.run(ort::inputs!["input" => tensor])?;
        let (shape, context) = output["output"].try_extract_tensor::<f32>()?;
        let (tokens, dim) = (shape[1] as usize, shape[2] as usize);
        let context = context.to_vec();
        drop(output);
        let vocabulary = vocabulary();
        let mut cache: Vec<(Vec<i64>, Vec<f32>)> = (0..DEPTH * 4)
            .map(|_| (vec![1, HEADS as i64, 0, HEAD_DIM as i64], Vec::new()))
            .collect();
        let (mut rhythm, mut pitch, mut lift, mut articulation, mut slur) =
            (1i64, 0i64, 0i64, 0i64, 0i64);
        let mut symbols = Vec::new();
        for step in 0..MAX_SEQ_LEN {
            let token = |v: i64| Tensor::from_array(([1usize, 1], vec![v]));
            // After the first step only the first context vector is passed (homr's ONNX export).
            let context_tensor = if step == 0 {
                Tensor::from_array(([1usize, tokens, dim], context.clone()))?
            } else {
                Tensor::from_array(([1usize, 1, dim], context[..dim].to_vec()))?
            };
            let mut inputs: Vec<(Cow<str>, SessionInputValue)> = vec![
                ("rhythms".into(), token(rhythm)?.into()),
                ("pitchs".into(), token(pitch)?.into()),
                ("lifts".into(), token(lift)?.into()),
                ("articulations".into(), token(articulation)?.into()),
                ("slurs".into(), token(slur)?.into()),
                ("context".into(), context_tensor.into()),
                (
                    "cache_len".into(),
                    Tensor::from_array(([1usize], vec![step as i64]))?.into(),
                ),
            ];
            for (i, (shape, data)) in cache.iter().enumerate() {
                let shape: Vec<usize> = shape.iter().map(|&v| v as usize).collect();
                inputs.push((
                    format!("cache_in{i}").into(),
                    Tensor::from_array((shape, data.clone()))?.into(),
                ));
            }
            let outputs = self.decoder.run(inputs)?;
            let pick = |name: &str| -> Result<usize> {
                let (shape, data) = outputs[name].try_extract_tensor::<f32>()?;
                let n = *shape.last().unwrap() as usize;
                Ok(argmax(&data[data.len() - n..]))
            };
            let (r, p, l, a, s, pos) = (
                pick("out_rhythms")?,
                pick("out_pitchs")?,
                pick("out_lifts")?,
                pick("out_articulations")?,
                pick("out_slurs")?,
                pick("out_positions")?,
            );
            if r == EOS {
                break;
            }
            let (_, attention) = outputs["attention"].try_extract_tensor::<f32>()?;
            let attention = (attention.len() >= 2).then(|| (attention[0], attention[1]));
            for (i, slot) in cache.iter_mut().enumerate() {
                let (shape, data) =
                    outputs[format!("cache_out{i}").as_str()].try_extract_tensor::<f32>()?;
                *slot = (shape.to_vec(), data.to_vec());
            }
            // detokenize drops the sequence tokens
            let text = |list: &Vec<String>, i: usize| -> String {
                let t = &list[i];
                if ["[BOS]", "[EOS]", "[PAD]"].contains(&t.as_str()) {
                    String::new()
                } else {
                    t.clone()
                }
            };
            symbols.push(Symbol {
                rhythm: text(&vocabulary.rhythm, r),
                pitch: text(&vocabulary.pitch, p),
                lift: text(&vocabulary.lift, l),
                articulation: text(&vocabulary.articulation, a),
                slur: text(&vocabulary.slur, s),
                position: text(&vocabulary.position, pos),
                attention,
            });
            (rhythm, pitch, lift, articulation, slur) =
                (r as i64, p as i64, l as i64, a as i64, s as i64);
        }
        Ok(symbols)
    }
}
