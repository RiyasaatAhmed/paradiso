import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { PlaybackClock, type MediaState } from '../client/player/clock.ts';

const TICK_MS = 120; // how often the player looks

/** A clock and the element it reads, with time that only moves when told to. */
function watch() {
  const clock = new PlaybackClock();
  const media = { currentTime: 0, paused: false, seeking: false, readyState: 4 };
  let now = 1000;
  const read = (): number => clock.read(media as MediaState, now);

  /** Lets time pass. `advance` is how the element's own clock behaves meanwhile. */
  const run = (seconds: number, advance: (elapsed: number) => void = () => {}): number => {
    for (let ms = TICK_MS; ms <= seconds * 1000; ms += TICK_MS) {
      now += TICK_MS;
      advance(TICK_MS / 1000);
      read();
    }
    return read();
  };

  /** An element whose clock works, optionally stopping at a length it believes in. */
  const ticking = (limit = Infinity) => (elapsed: number) => {
    media.currentTime = Math.min(media.currentTime + elapsed, limit);
  };

  read();
  return { clock, media, run, read, ticking, sleep: (ms: number) => (now += ms) };
}

const near = (actual: number, expected: number, within = 0.3): void =>
  assert.ok(Math.abs(actual - expected) <= within, `${actual} should be within ${within} of ${expected}`);

describe('PlaybackClock', () => {
  it('is exactly the element clock while that is running', () => {
    const { media, run, ticking } = watch();
    assert.equal(run(600, ticking()), media.currentTime);
  });

  it('keeps going when the element clock stops under a moving picture', () => {
    // What a Samsung TV was logged doing: duration 1.04, currentTime stuck at it.
    const { media, run, ticking } = watch();
    near(run(615, ticking(1.040999)), 615);
    assert.equal(media.currentTime, 1.040999);
  });

  it('stands still through a pause, then carries on from the same place', () => {
    const { media, run, ticking } = watch();
    const pausedAt = run(60, ticking(1.04));
    media.paused = true;
    assert.equal(run(300), pausedAt);
    media.paused = false;
    near(run(10), pausedAt + 10);
  });

  it('does not count time spent waiting for data or seeking', () => {
    const { media, run, ticking } = watch();
    const before = run(60, ticking(1.04));
    media.readyState = 2;
    assert.equal(run(20), before);
    media.readyState = 4;
    media.seeking = true;
    assert.equal(run(20), before);
  });

  it('does not count the moments before the first frame moves', () => {
    // The same TV reports itself ready and playing at 0.00 for a while first.
    const { run, ticking } = watch();
    assert.equal(run(2), 0);
    near(run(30, ticking(1.04)), 30);
  });

  it('is not pulled back when a stopped clock twitches, whichever way it goes', () => {
    // Pausing makes the element refresh its clock, which can move it a little.
    const { media, run, read, ticking } = watch();
    const pausedAt = run(615, ticking(0.85));
    media.paused = true;
    for (const twitch of [0.8, 0.85, 6.013, 0.85, 0]) {
      media.currentTime = twitch;
      assert.equal(read(), pausedAt, `after the element said ${twitch}`);
    }
    media.paused = false;
    near(run(10), pausedAt + 10);
  });

  it('believes the element again once it has caught up', () => {
    // A stall the element never owned up to: counted here, but not really film.
    const { media, run, ticking } = watch();
    run(60, ticking());
    near(run(10), 70);
    assert.equal(run(30, ticking()), media.currentTime);
  });

  it('follows a jump backwards', () => {
    const { media, run, read, ticking } = watch();
    run(600, ticking());
    media.currentTime = 30;
    assert.equal(read(), 30);
  });

  it('does not count the time the page was asleep', () => {
    const { run, read, ticking, sleep } = watch();
    const before = run(60, ticking(1.04));
    sleep(3 * 60 * 60 * 1000);
    near(read(), before, 1);
  });

  it('starts over with each stream', () => {
    const { clock, media, run, read, ticking } = watch();
    run(60, ticking(1.04));
    clock.reset();
    media.currentTime = 0;
    assert.equal(read(), 0);
  });

  it('goes where the element is sent, even when its clock had stopped short of it', () => {
    const { clock, media, run, read, ticking } = watch();
    run(615, ticking(1.04));
    media.currentTime = 605;
    clock.reset(605);
    assert.equal(read(), 605);
  });
});
