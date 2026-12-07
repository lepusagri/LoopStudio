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
