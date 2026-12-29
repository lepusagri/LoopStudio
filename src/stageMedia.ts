import { invoke } from '@tauri-apps/api/core';
import { androidPreview, fileAccept, mobileApp } from './platform';

/** Size of one piece on Android (before base64). */
const PIECE = 2 * 1024 * 1024;

function base64(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/**
 * Copies a picked file (or recording) into the app's cache and answers its path, for the
 * native side to read. On Android the web view cannot hand binary data to a command, so the
 * file goes over in pieces.
 */
export async function stageMedia(blob: Blob): Promise<string> {
  if (!mobileApp) return invoke<string>('stage_media', await blob.arrayBuffer());
  const upload = crypto.randomUUID().replace(/-/g, '');
  for (let offset = 0; ; offset += PIECE) {
    const piece = new Uint8Array(await blob.slice(offset, offset + PIECE).arrayBuffer());
    const done = offset + PIECE >= blob.size;
    const path = await invoke<string | null>('stage_media_chunk', {
      upload,
      offset,
      data: base64(piece),
      done,
    });
    if (done) {
      if (!path) throw new Error('stage_media_chunk');
      return path;
    }
  }
}

/**
 * Calls a command that takes binary data (`binary_body.rs`). Android's web view sends every
 * call as JSON, so raw bytes never arrive there: the body is staged into the cache first and
 * the command reads it from there.
 */
export async function invokeBinary<T>(cmd: string, body: ArrayBuffer): Promise<T> {
  if (!androidPreview) return invoke<T>(cmd, body);
  return invoke<T>(cmd, { staged: await stageMedia(new Blob([body])) });
}

/**
 * Lets the user pick a file with the web view's own chooser (on Android the system dialog
 * answers no file path), staged into the cache. Resolves to null when nothing was picked.
 */
export async function pickAndStage(
  accept: string,
  onChosen?: (file: File) => void,
): Promise<{ path: string; name: string } | null> {
  const [first] = await pickAndStageMany(accept, false, onChosen && (([file]) => file && onChosen(file)));
  return first ?? null;
}

/**
 * Like `pickAndStage`, but the chooser may take several files; staged one after the other.
 * Always settles: iOS reports neither a cancelled chooser nor, for an input outside the page,
 * always the choice, so the input sits in the page and a return without a choice counts as none.
 * The names come without their ending.
 *
 * `onChosen` sees the files before they are copied and may throw to refuse them. With it there is
 * no such time limit: a large file can take the system longer to hand over. A cancelled chooser
 * may then stay unanswered, so the caller must not block anything before `onChosen`.
 */
export function pickAndStageMany(
  accept: string,
  multiple = true,
  onChosen?: (files: File[]) => void,
): Promise<{ path: string; name: string }[]> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = multiple;
    input.hidden = true;
    const filter = accept && fileAccept(accept);
    if (filter) input.accept = filter;
    let settled = false;
    let fallback: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      settled = true;
      if (fallback) clearTimeout(fallback);
      window.removeEventListener('focus', back);
      document.removeEventListener('visibilitychange', back);
      input.remove();
    };
    // Back on the page: the choice, if any, follows within a moment.
    const back = () => {
      if (document.visibilityState !== 'visible' || settled) return;
      if (fallback) clearTimeout(fallback);
      fallback = setTimeout(() => {
        if (settled || input.files?.length) return;
        finish();
        resolve([]);
      }, 1500);
    };
    input.addEventListener('change', () => {
      if (settled) return;
      const files = [...(input.files ?? [])];
      finish();
      void (async () => {
        onChosen?.(files);
        const staged: { path: string; name: string }[] = [];
        for (const file of files)
          staged.push({ path: await stageMedia(file), name: file.name.replace(/\.[^.]+$/, '') });
        return staged;
      })().then(resolve, (error: unknown) =>
        reject(error instanceof Error ? error : new Error(String(error))),
      );
    });
    input.addEventListener('cancel', () => {
      if (settled) return;
      finish();
      resolve([]);
    });
    document.body.appendChild(input);
    if (onChosen) {
      input.click();
      return;
    }
    // Listened to only after the chooser opened, so the click itself does not count as a return.
    setTimeout(() => {
      if (settled) return;
      window.addEventListener('focus', back);
      document.addEventListener('visibilitychange', back);
    }, 300);
    input.click();
  });
}
