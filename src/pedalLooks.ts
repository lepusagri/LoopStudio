/**
 * The rendered pedals and where their parts sit. All pictures come from one camera, so knobs,
 * slider caps and the foot switch lie on every body. Places are in percent of a body's picture.
 */
import cabinet from './pedals/cabinet.webp';
import chorus from './pedals/chorus.webp';
import compressor from './pedals/compressor.webp';
import delay from './pedals/delay.webp';
import eq from './pedals/eq.webp';
import gate from './pedals/gate.webp';
import knobBlack from './pedals/knob-black.webp';
import knobCream from './pedals/knob-cream.webp';
import knobSilver from './pedals/knob-silver.webp';
import nam from './pedals/nam.webp';
import pitch from './pedals/pitch.webp';
import plugin from './pedals/plugin.webp';
import reverb from './pedals/reverb.webp';
import wah from './pedals/wah.webp';
import type { BuiltinInfo, LinkSpec, ParamInfo } from './sound';

export type Place = readonly [x: number, y: number];

export type PedalLook = {
  body: string;
  /** Knobs in the order of the effect's parameters; with `travel` they are sliders. */
  knobs: readonly Place[];
  /** The strip of the knob's positions. */
  knob?: string;
  /** The ends of a slider's way: at its highest and at its lowest value. */
  travel?: readonly [top: number, bottom: number];
  /** The foot switch; null: the whole foot plate is the switch. */
  foot: Place | null;
  led: Place;
  /** The middle of the name's line. */
  label: number;
};

/** How many positions a knob's strip has, and the wah's rocker. */
export const KNOB_STEPS = 31;
export const ROCKER_STEPS = 9;

const standard = { foot: [50, 70.98], led: [72.5, 71.91], label: 53.62 } as const;
/** Amp and cabinet stand behind a small foot switch box. */
const withBox = { knobs: [], foot: [50, 76.27], led: [72.5, 77.19], label: 60.48 } as const;
const three: Place[] = [
  [32.5, 19.56],
  [67.5, 19.56],
  [50, 36.59],
];
const four: Place[] = [
  [33.5, 18.93],
  [66.5, 18.93],
  [33.5, 36.27],
  [66.5, 36.27],
];

const LOOKS: Record<string, PedalLook> = {
  gate: {
    body: gate,
    knob: knobBlack,
    knobs: [
      [33.5, 24.93],
      [66.5, 24.93],
    ],
    foot: null,
    led: [78, 43.22],
    label: 52.48,
  },
  compressor: { ...standard, body: compressor, knob: knobBlack, knobs: four },
  nam: { ...withBox, body: nam },
  cabinet: { ...withBox, body: cabinet },
  wah: { body: wah, knobs: [], foot: [50, 73.45], led: [72.5, 74.37], label: 57.02 },
  eq: {
    ...standard,
    body: eq,
    knobs: [
      [32, 28.39],
      [50, 28.39],
      [68, 28.39],
    ],
    travel: [17.03, 39.74],
  },
  chorus: { ...standard, body: chorus, knob: knobSilver, knobs: three },
  delay: { ...standard, body: delay, knob: knobCream, knobs: four },
  reverb: { ...standard, body: reverb, knob: knobSilver, knobs: three },
  pitch: {
    ...standard,
    body: pitch,
    knob: knobBlack,
    knobs: [
      [33.5, 37.85],
      [66.5, 37.85],
    ],
  },
};
const PLUGIN: PedalLook = { ...standard, body: plugin, knobs: [] };

/** The pedal for `link`: plugins, and effects without one of their own, get the one with a screen. */
export const pedalLook = (link: LinkSpec): PedalLook => (!link.external && LOOKS[link.kind]) || PLUGIN;

/** A switch: a parameter from 0 to 1 without a unit. */
export const isSwitch = (param: ParamInfo) => param.min === 0 && param.max === 1 && !param.unit;

/** The parameters on the pedal itself, one per knob; the others are in its settings. */
export const pedalParams = (look: PedalLook, info: BuiltinInfo | undefined): ParamInfo[] =>
  (info?.params ?? [])
    .filter((param) => !isSwitch(param) && param.max > param.min)
    .slice(0, look.knobs.length);
