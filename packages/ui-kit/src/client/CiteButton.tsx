// A shared button across detail views that inserts `@[label](cs:<kind>/<id>)` into chat.

import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { strings } from "./strings.ts";

export interface CiteButtonProps {
  /** Override button label; defaults to `"채팅에 인용"`. */
  label?: string;
  disabled?: boolean;
  className?: string | undefined;
  onCite: () => void;
  /** Test and tooling handles, put on the button. */
  [dataAttribute: `data-${string}`]: string | undefined;
}

/**
 * Render a standard outline button that cites the focused project item into chat.
 */
export function CiteButton({
  label = strings.citeInChat,
  disabled = false,
  className,
  onCite,
  ...rest
}: CiteButtonProps) {
  return (
    <Button
      {...rest}
      variant="outline"
      size="sm"
      disabled={disabled}
      className={className}
      onClick={onCite}
    >
      {label}
    </Button>
  );
}
