// Keep quick scrolls from starting a decoder or a thumbnail request for every row.
function createThumbnailQueue(limit: number) {
  const pending = new Set<() => Promise<void>>();
  let running = 0;
  const startNext = () => {
    const task = pending.values().next().value;
    if (!task || running >= limit) return;
    pending.delete(task);
    running++;
    void task().finally(() => {
      running--;
      startNext();
    });
  };
  return (task: () => Promise<void>) => {
    pending.add(task);
    startNext();
    return () => pending.delete(task);
  };
}

export const queuePoster = createThumbnailQueue(3);
export const queueThumbnail = createThumbnailQueue(6);
