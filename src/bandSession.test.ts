import { describe, expect, it } from 'vitest';
import { filesToFetch } from './bandSession';

describe('files a band tablet fetches', () => {
  const files = [
    { path: 'project.loopstudio' },
    { path: 'recording.mp4' },
    { path: 'materials/abc.json' },
    { path: 'assets/notation/abc.gp5' },
    { path: 'assets/audio/guitar.ogg' },
    { path: 'assets/audio/drums.wav' },
  ];

  it('leaves out the separated tracks without its own sound', () => {
    expect(filesToFetch(files, false).map((file) => file.path)).toEqual([
      'project.loopstudio',
      'recording.mp4',
      'materials/abc.json',
      'assets/notation/abc.gp5',
    ]);
  });

  it('fetches everything with its own sound', () => {
    expect(filesToFetch(files, true)).toEqual(files);
  });
});
