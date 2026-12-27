import { Transform } from 'node:stream';

/**
 * States how long the film is at the front of a stream that is still being made.
 *
 * ffmpeg writes the header before it has seen a single frame, so every duration
 * in it is zero. Chrome reads that as "not known yet" and keeps revising the
 * length as the film arrives. Samsung's TV browser makes up its mind once, when
 * the stream opens: with nothing stated, it takes the first fragment -- about a
 * second -- to be the whole film, and never lets `currentTime` past it. The
 * picture played on while the scrubber stood still, the resume point was saved
 * wherever the viewer had pressed play, and a pause could not be undone because,
 * as far as the TV knew, the film was already over.
 *
 * The probe knows the real length, so this fills the zeros in. It must only
 * ever fill them in: the fragments that follow find their samples by absolute
 * position in the stream, so a header that grew by one byte would send every
 * one of them to the wrong place.
 */

/** A real header is a kilobyte or two. Whatever reaches this size is not one. */
const HEADER_LIMIT = 1 << 20;

/** Durations are 32 bits wide here, and all ones is reserved for "unknown". */
const LONGEST = 0xfffffffe;

/** One MP4 box: its type, and where its contents start and stop. */
interface Box {
  type: string;
  start: number;
  end: number;
}

/** The boxes in a stretch of MP4, stopping short of any that is incomplete. */
function* boxesIn(mp4: Buffer, start: number, end: number): Generator<Box> {
  let at = start;
  while (at + 8 <= end) {
    const size = mp4.readUInt32BE(at);
    if (size < 8 || at + size > end) return;
    yield { type: mp4.toString('latin1', at + 4, at + 8), start: at + 8, end: at + size };
    at += size;
  }
}

/**
 * Writes the length into every place the header keeps one. Each is counted in
 * ticks of a clock: the film's for `mvhd` and `tkhd`, the track's own for `mdhd`.
 */
function fillIn(mp4: Buffer, moov: Box, seconds: number): void {
  let filmClock = 0;
  const write = (at: number, ticksPerSecond: number): void => {
    mp4.writeUInt32BE(Math.min(Math.round(seconds * ticksPerSecond), LONGEST), at);
  };

  const visit = (parent: Box): void => {
    for (const box of boxesIn(mp4, parent.start, parent.end)) {
      if (box.type === 'trak' || box.type === 'mdia') {
        visit(box);
        continue;
      }

      // Version 1 lays these out with 64-bit fields. ffmpeg only needs it for a
      // length it already knows, so meeting one means there is nothing to fill.
      if (mp4[box.start] !== 0) continue;

      if (box.type === 'mvhd') {
        filmClock = mp4.readUInt32BE(box.start + 12);
        write(box.start + 16, filmClock);
      } else if (box.type === 'tkhd') {
        write(box.start + 20, filmClock);
      } else if (box.type === 'mdhd') {
        write(box.start + 16, mp4.readUInt32BE(box.start + 12));
      }
    }
  };
  visit(moov);
}

/**
 * A stream to pipe ffmpeg's output through. It holds back the first bytes until
 * the header is whole, fills in the length, and from then on passes everything
 * straight along.
 */
export function createLengthStamp(seconds: number): Transform {
  // Null once there is nothing left to do, which is from the start if the probe
  // could not say how long the film is.
  let header: Buffer | null = seconds > 0 ? Buffer.alloc(0) : null;

  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      if (!header) {
        done(null, chunk);
        return;
      }

      header = Buffer.concat([header, chunk]);
      const moov = [...boxesIn(header, 0, header.length)].find((box) => box.type === 'moov');
      if (!moov && header.length < HEADER_LIMIT) {
        done(); // the rest of it is still on its way
        return;
      }

      if (moov) fillIn(header, moov, seconds);
      const ready = header;
      header = null;
      done(null, ready);
    },

    // ffmpeg stopped before finishing its header. Hand over what there was.
    flush(done) {
      done(null, header);
    },
  });
}
