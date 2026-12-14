import {useEffect, useRef, useState} from "react";

/**
 * The app's single error notice.
 *
 * Errors used to render inside the workspace pane, which meant a failure raised by a
 * surface the reader was not looking at appeared in a place they had no reason to look, and
 * the same string twice in a row was announced once (an unchanged text node is not a new
 * announcement). Both are fixed here rather than per panel: one region, pinned under the
 * header, that says what failed and stays until it is dismissed.
 *
 * `role="alert"` is assertive on purpose -- these are failures, not progress. Panels keep
 * their own inline errors for field-level refusals; this is only for the message the shell
 * owns.
 */
export function AppNotice({message, onDismiss}: {
  message: string;
  onDismiss: () => void;
}) {
  /** A repeat of the same text is a new event, so it must remount to be announced again. */
  const [generation, setGeneration] = useState(0);
  const previous = useRef<string>("");

  useEffect(() => {
    if (message && message === previous.current) setGeneration(value => value + 1);
    previous.current = message;
  }, [message]);

  if (!message) return null;

  return <div className="app-notice" role="alert" key={`${generation}:${message}`}
    data-testid="app-notice">
    <span className="app-notice-text">{message}</span>
    <button type="button" className="app-notice-dismiss" onClick={onDismiss}
      aria-label="Dismiss this error">Dismiss</button>
  </div>;
}
