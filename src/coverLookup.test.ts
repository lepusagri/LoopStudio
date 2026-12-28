import { expect, it } from 'vitest';
import { songToSearch } from './coverLookup';

it('takes title and artist from the file name', () => {
  expect(songToSearch('Probe', '03 The Band - Night Drive (Official Video) [HD].mp4')).toEqual({
    title: 'Night Drive',
    artist: 'The Band',
  });
});

it('takes the project name when the file name has no artist', () => {
  expect(songToSearch('The Band - Night Drive', 'recording.mp3')).toEqual({
    title: 'Night Drive',
    artist: 'The Band',
  });
  expect(songToSearch('Night Drive', 'video_1234.mp4')).toEqual({ title: 'Night Drive', artist: '' });
});

it('keeps a title that stands in brackets altogether', () => {
  expect(songToSearch('(Untitled)', 'a.mp3').title).toBe('(Untitled)');
});
