import { t } from './i18n';

/** MainActivity's bridge on Android (see scripts/android/MainActivity.kt); absent elsewhere. */
type MicrophoneBridge = {
  hasMicrophone?(): boolean;
  requestMicrophone?(): void;
};

/**
 * Android asks before an app may record. Asks for the microphone if needed and waits up to a
 * minute for the answer; on the desktop (and with an older APK) there is nothing to ask.
 */
export async function ensureMicrophone(): Promise<void> {
  const bridge = (globalThis as { LoopStudioAndroid?: MicrophoneBridge }).LoopStudioAndroid;
  if (!bridge?.hasMicrophone || !bridge.requestMicrophone || bridge.hasMicrophone()) return;
  bridge.requestMicrophone();
  for (let waited = 0; waited < 60_000; waited += 250) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (bridge.hasMicrophone()) return;
  }
  throw new Error(
    t(
      'Recording and monitoring need the microphone. Please allow it for LoopStudio in the Android settings (Apps → LoopStudio → Permissions).',
    ),
  );
}
