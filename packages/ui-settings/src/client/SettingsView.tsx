// The body of the section: a heading and one of three screens, never side by side: the list of
// servers, the form (add or edit one) or the model files of one server. The state of the screens
// lives in the store; what the user is typing lives in the form.
// Test handles: `data-cs-servers="list|form|models"` on the screen shown.

import type { InjectFace, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import type { ServerView } from "@cs/comfy-servers/types";
import { useEffect, useState } from "react";
import type { SettingsInjected } from "./contract.ts";
import { ModelsView } from "./ModelsView.tsx";
import { ServerForm } from "./ServerForm.tsx";
import { ServerList } from "./ServerList.tsx";
import styles from "./SettingsView.module.css";
import { strings } from "./strings.ts";

export type SettingsViewProps = PropsRuntime<"settings.section"> & InjectFace<SettingsInjected>;

type Screen =
  | { kind: "list" }
  | { kind: "form"; server: ServerView | null }
  | { kind: "models"; server: ServerView };

/**
 * Draw the section.
 * @param props - the section's props with the store's control and hooks.
 * @returns the section.
 */
export function SettingsView({ control, useServers, useModels, useBusy }: SettingsViewProps) {
  const servers = useServers((value) => value);
  const models = useModels((value) => value);
  const busy = useBusy((value) => value);
  const [screen, setScreen] = useState<Screen>({ kind: "list" });

  useEffect(() => {
    control.load();
    return () => {
      control.closeModels();
    };
  }, [control]);

  const toList = (): void => {
    control.closeModels();
    setScreen({ kind: "list" });
  };

  return (
    <section className={styles.root} data-cs-servers-section="">
      <h3 className={styles.title}>{strings.title}</h3>
      {screen.kind === "list" && (
        <ServerList
          state={servers}
          busy={busy}
          control={control}
          onAdd={() => {
            setScreen({ kind: "form", server: null });
          }}
          onEdit={(server) => {
            setScreen({ kind: "form", server });
          }}
          onModels={(server) => {
            control.openModels(server.id);
            setScreen({ kind: "models", server });
          }}
        />
      )}
      {screen.kind === "form" && (
        <ServerForm
          // A form starts over for another server.
          key={screen.server?.id ?? "new"}
          server={screen.server}
          servers={servers.servers}
          busy={busy}
          control={control}
          onClose={toList}
        />
      )}
      {screen.kind === "models" && (
        <ModelsView server={screen.server} state={models} control={control} onBack={toList} />
      )}
    </section>
  );
}
