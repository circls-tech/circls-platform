export interface CardImage {
  bytes: Uint8Array<ArrayBuffer>;
  contentType: string;
  /** False when something was, or may be, missing (a photo that didn't load,
   *  the brand fonts): worth serving, but not worth keeping for long. */
  complete: boolean;
}

/** The card can't be drawn now: too many are waiting, or it took too long. */
export class CardUnavailable extends Error {}

interface ImageCacheOptions {
  /** Finished cards to keep. */
  max: number;
  /** How long to keep an incomplete one. */
  incompleteMs: number;
  /** Cards that may be under way at once; more are refused. */
  maxPending: number;
  /** Longest one drawing may hold up the others. */
  drawMs: number;
}

function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new CardUnavailable('drawing took too long')), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/**
 * Finished share images, kept in memory, and drawn one at a time.
 *
 * Drawing is heavy and mostly blocks the server's only thread, so a burst of
 * link previews could hold up every page on the site. Requests for the same
 * card share one drawing, different cards wait their turn, and a finished
 * card is reused until `max` newer ones push it out. The key must hold
 * everything the picture shows, so an edited listing gets a new one.
 *
 * `load` fetches what a card needs and runs at once, alongside other cards';
 * only `draw` waits for its turn, so slow downloads don't add up.
 */
export function createImageCache({ max, incompleteMs, maxPending, drawMs }: ImageCacheOptions) {
  const done = new Map<string, { image: CardImage; expires: number }>();
  const pending = new Map<string, Promise<CardImage>>();
  let last: Promise<unknown> = Promise.resolve();

  return function get<T>(
    key: string,
    load: () => Promise<T>,
    draw: (loaded: T) => Promise<CardImage>,
  ): Promise<CardImage> {
    const hit = done.get(key);
    if (hit) {
      done.delete(key);
      if (hit.expires > Date.now()) {
        done.set(key, hit); // back in as the most recently used
        return Promise.resolve(hit.image);
      }
    }
    const running = pending.get(key);
    if (running) return running;
    if (pending.size >= maxPending) return Promise.reject(new CardUnavailable('too many cards waiting'));

    const inTurn = (loaded: T) => {
      const turn = last.then(() => within(draw(loaded), drawMs));
      last = turn.catch(() => undefined); // a failed card must not stop the queue
      return turn;
    };
    const next = load().then(inTurn).then((image) => {
      done.set(key, { image, expires: image.complete ? Infinity : Date.now() + incompleteMs });
      if (done.size > max) done.delete(done.keys().next().value!);
      return image;
    });
    const settled = next.finally(() => pending.delete(key));
    pending.set(key, settled);
    return settled;
  };
}
