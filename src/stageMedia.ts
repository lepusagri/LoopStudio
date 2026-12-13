import { invoke } from '@tauri-apps/api/core';
import { fileAccept, mobileApp } from './platform';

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
 * Lets the user pick a file with the web view's own chooser (on Android the system dialog
 * answers no file path), staged into the cache. Resolves to null when nothing was picked.
 */
export async function pickAndStage(accept: string): Promise<{ path: string; name: string } | null> {
  const [first] = await pickAndStageMany(accept, false);
  return first ?? null;
}

/** Like `pickAndStage`, but the chooser may take several files; staged one after the other. */
export function pickAndStageMany(accept: string, multiple = true): Promise<{ path: string; name: string }[]> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = multiple;
    const filter = accept && fileAccept(accept);
    if (filter) input.accept = filter;
    input.addEventListener('change', () => {
      const files = [...(input.files ?? [])];
      void (async () => {
        const staged: { path: string; name: string }[] = [];
        for (const file of files)
          staged.push({ path: await stageMedia(file), name: file.name.replace(/\.[^.]+$/, '') });
        return staged;
      })().then(resolve, (error: unknown) =>
        reject(error instanceof Error ? error : new Error(String(error))),
      );
    });
    input.addEventListener('cancel', () => resolve([]));
    input.click();
  });
}
