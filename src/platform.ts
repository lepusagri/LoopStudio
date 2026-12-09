// Mobile preview capabilities are explicit so desktop-only actions stay honest.

/**
 * LoopStudio in a browser, served by a master device's web access (`web_access.rs`): the master
 * marks the page it serves with this meta tag.
 */
export const webClient =
  typeof document !== 'undefined' && !!document.querySelector('meta[name="loopstudio-web"]');

/** The Android app (preview). A browser on an Android phone is a web client instead. */
export const androidPreview =
  !webClient && typeof navigator !== 'undefined' && /\bAndroid\b/i.test(navigator.userAgent);

/**
 * An iPhone or iPad, in the app or in any browser: all of them run on WebKit, with the same
 * media quirks. The iPad's browser may claim to be a Mac; touch tells them apart.
 */
export const iosDevice =
  typeof navigator !== 'undefined' &&
  (/\b(iPhone|iPad|iPod)\b/.test(navigator.userAgent) ||
    (/\bMacintosh\b/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));

/** The iOS app (iPhone/iPad). Safari on an iPhone is a web client instead. */
export const iosApp = !webClient && iosDevice;

/**
 * The app on a phone or tablet (Android or iOS): files come through the web view's chooser,
 * projects live in the app's storage, and the desktop's analysis runtime is missing.
 */
export const mobileApp = androidPreview || iosApp;

/**
 * File endings Android's `MimeTypeMap` knows. The Android web view turns every `.ending` of an
 * `accept` filter into a MIME type through it and silently drops the ones it does not know.
 */
const androidKnownEndings = new Set([
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.txt',
  '.mid',
  '.midi',
  '.mp3',
  '.wav',
  '.flac',
  '.ogg',
  '.m4a',
  '.aac',
  '.mp4',
  '.webm',
  '.mov',
  '.mkv',
]);

/**
 * The `accept` filter for a file chooser. iOS turns it into file types and greys out every
 * file in the Files app (even plain MP3s), so there the chooser offers everything and the
 * caller's own check decides. Android greys out files whose ending it has no MIME type for
 * (Guitar Pro, `.lrc`), so a filter with such an ending offers everything there too.
 */
export function fileAccept(accept: string): string | undefined {
  if (iosApp) return undefined;
  if (
    androidPreview &&
    accept
      .split(',')
      .map((entry) => entry.trim().toLowerCase())
      .some((entry) => entry.startsWith('.') && !androidKnownEndings.has(entry))
  )
    return undefined;
  return accept;
}
