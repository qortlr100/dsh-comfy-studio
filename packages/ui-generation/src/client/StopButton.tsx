// The stop button of a batch that has not finished; disabled while its stop is out.

import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { useBusy } from "./busy.ts";
import type { GenerationActions } from "./contract.ts";
import { strings } from "./strings.ts";

export interface StopButtonProps {
  record: string;
  actions: Pick<GenerationActions, "cancel">;
  /** The test handle's attribute name (the value is the record when `valued`). */
  handle: "data-cs-gen-stop" | "data-cs-gen-detail-stop";
}

/**
 * Draw the stop button of one record.
 * @param props - the record, the cancel action and the test handle's name.
 * @returns the button.
 */
export function StopButton({ record, actions, handle }: StopButtonProps) {
  const [busy, start] = useBusy();
  const mark = { [handle]: handle === "data-cs-gen-stop" ? record : "" };
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={busy}
      {...mark}
      onClick={() => {
        start(() => actions.cancel(record));
      }}
    >
      {strings.list.stop}
    </Button>
  );
}
