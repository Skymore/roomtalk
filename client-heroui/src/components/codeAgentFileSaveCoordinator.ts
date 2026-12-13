export interface FileSaveResult {
  readonly _tag: 'Success' | 'Failure';
  readonly error?: string;
}

export interface FileSaveCoordinatorOptions {
  readonly fileKey: string;
  readonly debounceMs: number;
  readonly persist: (contents: string) => Promise<FileSaveResult>;
  readonly onPendingChange: (pending: boolean) => void;
  readonly onConfirmed: (contents: string) => void;
  readonly onError?: (error: string) => void;
}

interface PendingFileSave {
  edit: { contents: string; options: FileSaveCoordinatorOptions };
  timer: ReturnType<typeof setTimeout> | null;
  saving: boolean;
}

// A file can be closed and reopened while a previous editor's write is in flight.
// Keep a single writer per file, with only the newest unsaved edit behind it.
const pendingFiles = new Map<string, PendingFileSave>();

async function persistLatest(pending: PendingFileSave): Promise<void> {
  if (pending.saving) return;

  pending.saving = true;
  const { edit } = pending;
  const { contents, options } = edit;
  const result = await options.persist(contents);
  pending.saving = false;
  if (pending.edit !== edit) {
    if (pending.timer === null) void persistLatest(pending);
    return;
  }

  pendingFiles.delete(options.fileKey);
  if (result._tag === 'Success') {
    options.onConfirmed(contents);
    options.onPendingChange(false);
  } else {
    options.onError?.(result.error || 'File save failed.');
  }
}

export class FileSaveCoordinator {
  constructor(private readonly options: FileSaveCoordinatorOptions) {}

  change(contents: string): void {
    const { options } = this;
    const edit = { contents, options };
    const pending = pendingFiles.get(options.fileKey) ?? { edit, timer: null, saving: false };
    pending.edit = edit;
    pendingFiles.set(options.fileKey, pending);
    options.onPendingChange(true);
    if (pending.timer !== null) clearTimeout(pending.timer);
    pending.timer = setTimeout(() => {
      pending.timer = null;
      void persistLatest(pending);
    }, options.debounceMs);
  }

  dispose(): void {
    const pending = pendingFiles.get(this.options.fileKey);
    if (!pending || pending.edit.options !== this.options || pending.timer === null) return;
    clearTimeout(pending.timer);
    pending.timer = null;
    void persistLatest(pending);
  }
}
