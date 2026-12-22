export interface CardImage {
  bytes: Uint8Array<ArrayBuffer>;
  contentType: string;
  /** False when something was missing (a photo that didn't load, the brand
   *  fonts): worth serving, but not worth keeping for long. */
  complete: boolean;
}

/**
 * Finished share images, kept in memory, and drawn one at a time.
 *
 * Drawing is heavy and mostly blocks the server's only thread, so a burst of
 * link previews could hold up every page on the site. Requests for the same
 * card share one drawing, different cards wait their turn, and a finished
 * card is reused until `max` newer ones push it out. The key must hold
 * everything the picture shows, so an edited listing gets a new one.
 */
export function createImageCache({ max, incompleteMs }: { max: number; incompleteMs: number }) {
  const done = new Map<string, { image: CardImage; expires: number }>();
  const pending = new Map<string, Promise<CardImage>>();
  let last: Promise<unknown> = Promise.resolve();

  return function get(key: string, draw: () => Promise<CardImage>): Promise<CardImage> {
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

    const next = last.then(draw).then((image) => {
      done.set(key, { image, expires: image.complete ? Infinity : Date.now() + incompleteMs });
      if (done.size > max) done.delete(done.keys().next().value!);
      return image;
    });
    const settled = next.finally(() => pending.delete(key));
    pending.set(key, settled);
    last = settled.catch(() => undefined); // a failed card must not stop the queue
    return settled;
  };
}
