import { describe, expect, it } from 'vitest';
import { cssPoint, fileName, fitsEnding, sortDropped } from './fileDrag';

describe('files dragged into the window', () => {
  it('knows a file by its ending, whatever its case', () => {
    expect(fitsEnding('Song.LRC', ['lrc', 'txt'])).toBe(true);
    expect(fitsEnding('Song.gp5', ['gp', 'mid'])).toBe(false);
    expect(fitsEnding('lrc', ['lrc'])).toBe(false);
  });

  it('separates the files that fit', () => {
    const files = [{ name: 'a.mid' }, { name: 'b.jpg' }];
    expect(sortDropped(files, ['mid'])).toEqual({ fitting: [files[0]], others: [files[1]] });
  });

  it('takes the name from Windows and Mac paths', () => {
    expect(fileName('C:\\Musik\\Song.mp3')).toBe('Song.mp3');
    expect(fileName('/Users/band/Song.mp3')).toBe('Song.mp3');
  });

  it('scales the position on Windows only', () => {
    const point = { x: 300, y: 150 };
    expect(cssPoint(point, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 1.5)).toEqual({ x: 200, y: 100 });
    expect(cssPoint(point, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 2)).toEqual(point);
  });
});
