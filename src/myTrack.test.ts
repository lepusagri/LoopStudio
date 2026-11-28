import { expect, it } from 'vitest';
import { preferredTrack } from './myTrack';

const tracks = [
  { id: 0, name: 'Gesang', count: 1 },
  { id: 1, name: 'Rhythmusgitarre', count: 1 },
  { id: 2, name: 'Leadgitarre', count: 1 },
  { id: 3, name: 'Track 4', count: 1, program: 33 },
];

it('picks the first track of the chosen instrument, narrowed by a name', () => {
  expect(preferredTrack(tracks, { kind: 'guitar', name: '' })).toBe(1);
  expect(preferredTrack(tracks, { kind: 'guitar', name: 'lead' })).toBe(2);
  expect(preferredTrack(tracks, { kind: 'bass', name: '' })).toBe(3);
  expect(preferredTrack(tracks, { kind: '', name: 'gesang' })).toBe(0);
});

it('leaves the track alone when nothing is chosen or nothing fits', () => {
  expect(preferredTrack(tracks, { kind: '', name: ' ' })).toBeNull();
  expect(preferredTrack(tracks, { kind: 'drums', name: '' })).toBeNull();
});
