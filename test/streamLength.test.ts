import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { describe, it } from 'node:test';

import { createLengthStamp } from '../src/media/streamLength.ts';

const word = (value: number): Buffer => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
};

/** An MP4 box: size, type, contents. Numbers are written as 32-bit fields. */
function box(type: string, ...contents: (number | Buffer)[]): Buffer {
  const body = Buffer.concat(contents.map((part) => (typeof part === 'number' ? word(part) : part)));
  return Buffer.concat([word(body.length + 8), Buffer.from(type, 'latin1'), body]);
}

/** Durations as ffmpeg leaves them in a live stream, unless told otherwise. */
const header = (length: { film: number; video: number; audio: number }): Buffer =>
  Buffer.concat([
    box('ftyp', Buffer.from('isom'), 512),
    box(
      'moov',
      box('mvhd', 0, 0, 0, 1000, length.film),
      box('trak', box('tkhd', 3, 0, 0, 1, 0, length.film), box('mdia', box('mdhd', 0, 0, 0, 16000, length.video))),
      box('trak', box('tkhd', 3, 0, 0, 2, 0, length.film), box('mdia', box('mdhd', 0, 0, 0, 48000, length.audio))),
      box('mvex', box('trex', 0, 1, 1, 0, 0, 0))
    ),
  ]);

const unstated = header({ film: 0, video: 0, audio: 0 });
const stated = header({ film: 90_500, video: 1_448_000, audio: 4_344_000 }); // 90.5 seconds
const fragments = Buffer.concat([box('moof', 1, 2, 3), box('mdat', Buffer.from('mvhd tkhd mdhd, but only frames'))]);

const through = (chunks: Buffer[], seconds: number): Promise<Buffer> =>
  buffer(Readable.from(chunks).pipe(createLengthStamp(seconds)));

describe('createLengthStamp', () => {
  it('states the length everywhere the header keeps one, each in its own clock', async () => {
    // Exact equality is the point: the header may not grow, or every fragment
    // after it would look for its samples in the wrong place.
    assert.deepEqual(await through([unstated, fragments], 90.5), Buffer.concat([stated, fragments]));
  });

  it('copes with a header that arrives in pieces', async () => {
    const whole = Buffer.concat([unstated, fragments]);
    const bytes = Array.from(whole, (_, at) => whole.subarray(at, at + 1));
    assert.deepEqual(await through(bytes, 90.5), Buffer.concat([stated, fragments]));
  });

  it('leaves the stream alone when the length is not known', async () => {
    for (const unknown of [0, -5, NaN]) {
      assert.deepEqual(await through([unstated, fragments], unknown), Buffer.concat([unstated, fragments]));
    }
  });

  it('hands over whatever there was if ffmpeg stops before finishing the header', async () => {
    const partial = unstated.subarray(0, 60);
    assert.deepEqual(await through([partial], 90.5), partial);
  });

  it('does not hold back something that turns out not to be an MP4', async () => {
    const other = Buffer.alloc(3 << 20, 'x');
    assert.deepEqual(await through([other.subarray(0, 1 << 20), other.subarray(1 << 20)], 90.5), other);
  });
});
