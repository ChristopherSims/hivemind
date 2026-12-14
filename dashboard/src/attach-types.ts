/**
 * The handle an attach control exposes so a host can drive it without rendering its button.
 *
 * Two hosts need this: the compact composer, where all three kinds sit behind one `+`, and
 * drag-and-drop, which has a `File` and no picker to open. `pick` opens the OS dialog,
 * `upload` takes a file the host already has.
 */
export type AttachApi = {
  pick: () => void;
  upload: (file: File) => Promise<void>;
};
