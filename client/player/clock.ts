/**
 * How far into the stream the picture is, in seconds.
 *
 * Nearly always that is simply the element's `currentTime`. The exception is a
 * Samsung TV with the wrong idea of how long the stream is: its clock stops at
 * the length it believes in, while the film plays on past it. The server states
 * the right length now (see src/media/streamLength.ts), but a viewer's place in
 * a film is too much to lose to a television that takes no notice. So a clock
 * that has stopped under a moving picture is not believed, and the time is
 * counted here until it catches up.
 */

/** How long a clock may stand still during playback before it counts as stopped. */
const PATIENCE_SECONDS = 1.5;

/**
 * The same, for a clock that has yet to move at all. Longer, because that TV
 * reports itself playing for a second or two before the first frame does, and
 * those seconds are not film.
 */
const PATIENCE_AT_START_SECONDS = 4;

/**
 * The most a single reading can add. The player looks several times a second,
 * so a longer gap means the page was asleep, and most likely the film was too.
 */
const LONGEST_GAP_SECONDS = 1;

/** `HTMLMediaElement.HAVE_FUTURE_DATA`: there is film in hand to play. */
const HAVE_FUTURE_DATA = 3;

/** What the clock needs to know about a media element. */
export interface MediaState {
  readonly currentTime: number;
  readonly paused: boolean;
  readonly seeking: boolean;
  readonly readyState: number;
}

export class PlaybackClock {
  /** What the element said last, and where the picture was when it said it. */
  #reported = 0;
  #position = 0;
  /** Seconds played since then without the element's clock moving. */
  #unreported = 0;
  #lastReadMs: number | null = null;

  /** Called when a stream (re)starts, or the element is sent elsewhere in it. */
  reset(seconds = 0): void {
    this.#reported = seconds;
    this.#position = seconds;
    this.#unreported = 0;
  }

  /** Has to be called regularly during playback, since it counts between calls. */
  read(media: MediaState, nowMs: number = performance.now()): number {
    const gap = this.#lastReadMs === null ? 0 : (nowMs - this.#lastReadMs) / 1000;
    this.#lastReadMs = nowMs;

    const reported = media.currentTime || 0;
    if (reported !== this.#reported) {
      // A clock the picture has left behind may still twitch, and a pause is
      // just when it would. It has no say until it overtakes what was counted
      // here. One that has kept up is believed, jumps backwards included.
      const counted = this.#counted();
      const leftBehind = counted > this.#reported;
      this.#position = leftBehind ? Math.max(reported, counted) : reported;
      this.#reported = reported;
      this.#unreported = 0;
    } else if (!media.paused && !media.seeking && media.readyState >= HAVE_FUTURE_DATA) {
      this.#unreported += Math.min(gap, LONGEST_GAP_SECONDS);
    }
    return this.#counted();
  }

  #counted(): number {
    const patience = this.#reported > 0 ? PATIENCE_SECONDS : PATIENCE_AT_START_SECONDS;
    return this.#position + (this.#unreported > patience ? this.#unreported : 0);
  }
}
