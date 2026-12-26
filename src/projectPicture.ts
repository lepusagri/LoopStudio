/** Pictures for the projects page, made small in the web view: covers, photos and video stills. */

/** Side of the square pictures, in px: the largest place shows 96 px on a 3× screen. */
const SIDE = 480;

type Drawable = HTMLImageElement | HTMLVideoElement;

function sizeOf(source: Drawable) {
  return source instanceof HTMLVideoElement
    ? { width: source.videoWidth, height: source.videoHeight }
    : { width: source.naturalWidth, height: source.naturalHeight };
}

function draw(source: Drawable, side: number): CanvasRenderingContext2D {
  const { width, height } = sizeOf(source);
  const context = Object.assign(document.createElement('canvas'), { width: side, height: side }).getContext(
    '2d',
    { willReadFrequently: true },
  );
  if (!context || !width || !height) throw new Error('empty picture');
  const crop = Math.min(width, height);
  context.drawImage(source, (width - crop) / 2, (height - crop) / 2, crop, crop, 0, 0, side, side);
  return context;
}

/** The middle of a picture as a square JPEG, base64 without the `data:` part. */
function squareJpeg(source: Drawable): string {
  const { width, height } = sizeOf(source);
  const { canvas } = draw(source, Math.min(SIDE, width, height));
  return canvas.toDataURL('image/jpeg', 0.86).split(',')[1];
}

/** A picture from a file of the app or one the user has picked. */
export async function pictureFrom(url: string): Promise<string> {
  const image = new Image();
  image.crossOrigin = 'anonymous';
  image.src = url;
  await image.decode();
  return squareJpeg(image);
}

/** How much there is to see in RGBA pixels: 0 for one flat colour, such as a black frame. */
export function contrast(pixels: ArrayLike<number>): number {
  const count = Math.floor(pixels.length / 4);
  if (!count) return 0;
  let sum = 0,
    squares = 0;
  for (let i = 0; i < count; i++) {
    const light = 0.3 * pixels[i * 4] + 0.59 * pixels[i * 4 + 1] + 0.11 * pixels[i * 4 + 2];
    sum += light;
    squares += light * light;
  }
  return Math.sqrt(Math.max(0, squares / count - (sum / count) ** 2));
}

/** Resolves with the event, rejects with an error of the video or after `ms`. */
function event(video: HTMLVideoElement, name: string, ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = (error?: string) => {
      clearTimeout(timer);
      video.removeEventListener(name, good);
      video.removeEventListener('error', bad);
      signal.removeEventListener('abort', stop);
      if (error) reject(new Error(error));
      else resolve();
    };
    const good = () => done();
    const bad = () => done('video error');
    const stop = () => done('aborted');
    const timer = setTimeout(() => done('timeout'), ms);
    video.addEventListener(name, good);
    video.addEventListener('error', bad);
    signal.addEventListener('abort', stop);
  });
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A still from a video, from the place that shows most: many videos start black or with a title.
 * Fails where the web view cannot play the format.
 */
export async function videoStill(url: string, signal: AbortSignal): Promise<string> {
  const video = document.createElement('video');
  video.crossOrigin = 'anonymous';
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  try {
    const loaded = event(video, 'loadeddata', 15_000, signal);
    video.src = url;
    video.load();
    // iOS shows no frame before the video has played; muted it may start by itself.
    void video.play().then(
      () => video.pause(),
      () => {},
    );
    await loaded;
    video.pause();
    let best = { value: -1, data: '' };
    for (const place of [0.3, 0.55, 0.15]) {
      const there = event(video, 'seeked', 8000, signal);
      video.currentTime = (Number.isFinite(video.duration) ? video.duration : 10) * place;
      await there;
      // The frame reaches the screen a moment after the position does.
      await pause(120);
      const value = contrast(draw(video, 32).getImageData(0, 0, 32, 32).data);
      if (value > best.value) best = { value, data: squareJpeg(video) };
      if (value > 35) break;
    }
    if (best.value < 4) throw new Error('nothing to see');
    return best.data;
  } finally {
    video.removeAttribute('src');
    video.load();
  }
}
