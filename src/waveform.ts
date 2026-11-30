import { peaksFrom } from './music';
import { t } from './i18n';
import { decodeMedia, TooLargeError } from './decodedMedia';

/** The waveform of a recording, from the decoded samples it shares with the audio engine. */
export async function readWaveform(source: Blob | string, signal: AbortSignal): Promise<number[]> {
  try {
    const buffer = await decodeMedia(source, signal);
    return peaksFrom(buffer.getChannelData(0));
  } catch (error) {
    if (error instanceof TooLargeError)
      throw new Error(t('Waveform is available for files up to 200 MB.'), { cause: error });
    throw error;
  }
}
