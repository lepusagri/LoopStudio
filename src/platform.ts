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
 * The iOS app (iPhone/iPad). The iPad's web view may claim to be a Mac; touch tells them apart.
 * Safari on an iPhone is a web client instead.
 */
export const iosApp =
  !webClient &&
  typeof navigator !== 'undefined' &&
  (/\b(iPhone|iPad|iPod)\b/.test(navigator.userAgent) ||
    (/\bMacintosh\b/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));

/**
 * The app on a phone or tablet (Android or iOS): files come through the web view's chooser,
 * projects live in the app's storage, and the desktop's analysis runtime is missing.
 */
export const mobileApp = androidPreview || iosApp;
