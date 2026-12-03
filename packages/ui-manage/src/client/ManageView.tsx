// The manage view: the project's agent settings, the export and backup downloads, and the
// storage mirror. This file owns no state of its own: settings come from the project's state and
// change through `actions`, and the storage section reads through its store.

import { Switch } from "@deepseek-ai/dsh-client-ui-primitives";
import type { InjectFace, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import { Section, Spinner } from "@cs/ui-kit";
import type {} from "@cs/ui-shell/center-view";
import { useEffect } from "react";
import type { AgentSetting, ManageInjected } from "./contract.ts";
import styles from "./ManageView.module.css";
import { agentRunOf, backupUrl, exportUrl } from "./model.ts";
import { StorageSection } from "./StorageSection.tsx";
import { strings } from "./strings.ts";
import { VIEW_ID } from "./ids.ts";

export type ManageViewProps = PropsRuntime<"cs.center.view"> & InjectFace<ManageInjected>;

interface SettingRowProps {
  setting: AgentSetting;
  label: string;
  hint: string;
  on: boolean;
  busy: boolean;
  onChange: (on: boolean) => void;
}

/**
 * Draw one switch with its explanation.
 * @param props - the setting, its words, its value and what a flip does.
 * @returns the row.
 */
function SettingRow({ setting, label, hint, on, busy, onChange }: SettingRowProps) {
  return (
    <div className={styles.setting} data-cs-manage-setting={setting}>
      <div className={styles.settingText}>
        <div className={styles.settingLabel}>{label}</div>
        <p className={styles.hint}>{hint}</p>
      </div>
      <Switch checked={on} disabled={busy} label={label} onChange={onChange} />
    </div>
  );
}

/**
 * Draw the manage view of the open project. The state restarts when the project changes.
 * @param props - the project view props with the view's actions and hooks.
 * @returns the view.
 */
export function ManageView(props: ManageViewProps) {
  return <ManageBody key={props.projectId} {...props} />;
}

function ManageBody({
  projectId,
  actions,
  storage: control,
  useProject,
  useOperations,
  useBusy,
  useStorage,
}: ManageViewProps) {
  const feed = useProject((value) => value);
  const operations = useOperations((value) => value);
  const busy = useBusy((value) => value);
  const storage = useStorage((value) => value);

  useEffect(() => control.watch(), [control]);

  // A feed that still holds the previous project's state is not ours to draw.
  const state = feed.projectId === projectId ? feed.state : null;
  const gen = agentRunOf(state, "gen", operations);
  const blender = agentRunOf(state, "blender", operations);
  const speech = agentRunOf(state, "speech", operations);
  const image = agentRunOf(state, "image", operations);

  return (
    <div
      className={styles.root}
      data-cs-view={VIEW_ID}
      data-cs-view-project={projectId}
      data-cs-manage={projectId}
    >
      <div className={styles.scroll}>
        <Section
          title={strings.agent.title}
          description={strings.agent.description}
          data-cs-manage-section="agent"
        >
          {gen === null ? (
            <Spinner />
          ) : (
            <div className={styles.settings}>
              <SettingRow
                setting="gen"
                label={strings.agent.genLabel}
                hint={strings.agent.genHint}
                on={gen}
                busy={busy.gen}
                onChange={(on) => {
                  actions.setAgentRun("gen", on).catch(() => undefined);
                }}
              />
              {blender !== null && (
                <SettingRow
                  setting="blender"
                  label={strings.agent.blenderLabel}
                  hint={strings.agent.blenderHint}
                  on={blender}
                  busy={busy.blender}
                  onChange={(on) => {
                    actions.setAgentRun("blender", on).catch(() => undefined);
                  }}
                />
              )}
              {speech !== null && (
                <SettingRow
                  setting="speech"
                  label={strings.agent.speechLabel}
                  hint={strings.agent.speechHint}
                  on={speech}
                  busy={busy.speech}
                  onChange={(on) => {
                    actions.setAgentRun("speech", on).catch(() => undefined);
                  }}
                />
              )}
              {image !== null && (
                <SettingRow
                  setting="image"
                  label={strings.agent.imageLabel}
                  hint={strings.agent.imageHint}
                  on={image}
                  busy={busy.image}
                  onChange={(on) => {
                    actions.setAgentRun("image", on).catch(() => undefined);
                  }}
                />
              )}
            </div>
          )}
        </Section>
        <Section
          title={strings.export.title}
          description={strings.export.description}
          data-cs-manage-section="export"
        >
          <div className={styles.downloads}>
            <div className={styles.download}>
              <a
                className={styles.link}
                href={exportUrl(projectId)}
                download=""
                data-cs-manage-export=""
              >
                {strings.export.exportLabel}
              </a>
              <p className={styles.hint}>{strings.export.exportHint}</p>
            </div>
            <div className={styles.download}>
              <a
                className={styles.link}
                href={backupUrl(projectId)}
                download=""
                data-cs-manage-backup=""
              >
                {strings.export.backupLabel}
              </a>
              <p className={styles.hint}>{strings.export.backupHint}</p>
            </div>
          </div>
        </Section>
        <StorageSection projectId={projectId} storage={storage} control={control} />
      </div>
    </div>
  );
}
