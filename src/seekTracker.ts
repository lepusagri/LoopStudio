/**
 * Tells the player's own seeks (keeping the muted picture with the audio engine) apart from
 * seeks the engine has to follow (the user's, or a restored position).
 *
 * On iOS a seek of the <video> element takes longer than one animation frame. Without care the
 * player sent the next sync seek while the last was still running, a finished seek then looked
 * like the user's, and the engine jumped back to the picture's old position: playback kept
 * restarting. So a sync seek waits for the last one, and the user's seek always wins.
 */
export class SeekTracker {
  private pending = 0;
  private since = 0;
  private user = false;

  /** A sync seek that never reports back (no `seeked`) stops blocking after this long. */
  static readonly STALE_MS = 1000;

  /** Whether a seek to keep the picture with the engine may start now. */
  canSync(seeking: boolean, now: number): boolean {
    if (this.user || seeking) return false;
    if (this.pending > 0 && now - this.since < SeekTracker.STALE_MS) return false;
    this.pending = 0;
    return true;
  }

  startSync(now: number): void {
    this.pending += 1;
    this.since = now;
  }

  /** A seek the engine must follow (made through the player's `seek`). */
  startUser(): void {
    this.user = true;
  }

  /**
   * On the element's `seeked`: whether the engine should follow the picture. A newer seek
   * cancels the one before without its own `seeked`, so the user's seek clears everything.
   */
  finished(): boolean {
    if (this.user) {
      this.user = false;
      this.pending = 0;
      return true;
    }
    if (this.pending > 0) {
      this.pending -= 1;
      return false;
    }
    // Neither ours nor announced (e.g. the element's own controls): the engine follows.
    return true;
  }
}
