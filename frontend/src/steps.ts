import type { Measurement } from "./api";

// The firmware sends "S <steps since power-on>" every 10 seconds.
export function parseSteps(line: string): number | null {
  const match = /^S (\d{1,10})$/.exec(line.trim());
  return match ? Number(match[1]) : null;
}

const MAX_BATCH = 500;

type Options = {
  upload: (batch: Measurement[]) => Promise<unknown>;
  // Whether a failed upload can succeed later. Rejected samples are dropped, so
  // that one bad sample cannot block all the following ones.
  canRetry: (cause: unknown) => boolean;
  onSaved: (steps: number) => void;
  onError: (cause: unknown) => void;
};

// Turns the tracker's running total into step increments and uploads them.
// Create one per connection: the first total received is only a starting point.
export function createStepUploader({ upload, canRetry, onSaved, onError }: Options) {
  let previous: number | null = null;
  let pending: Measurement[] = [];
  let uploading = false;

  return async function receive(total: number): Promise<void> {
    // A smaller total means the board restarted; start counting again from there.
    const added = previous === null ? 0 : total - previous;
    previous = total;
    if (added > 0)
      pending.push({ sampleId: crypto.randomUUID(), recordedAt: new Date().toISOString(), steps: added });
    if (uploading || pending.length === 0) return;

    const batch = pending.slice(0, MAX_BATCH);
    uploading = true;
    try {
      // Retries keep their sample IDs, so the server ignores duplicates.
      await upload(batch);
      pending = pending.slice(batch.length);
      onSaved(batch.reduce((sum, item) => sum + item.steps, 0));
    } catch (cause) {
      if (!canRetry(cause)) pending = pending.slice(batch.length);
      onError(cause);
    } finally {
      uploading = false;
    }
  };
}
