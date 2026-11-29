// The showcase view: every part of the kit, group by group, with the buttons that switch dsh's
// theme so both schemes can be looked at.

import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import type { InjectFace, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import { EmptyState } from "@cs/ui-kit";
import type {} from "@cs/ui-shell/center-view";
import type { ShowcaseInjected } from "./contract.ts";
import { ChoiceSections } from "./sections/Choice.tsx";
import { DataSections } from "./sections/Data.tsx";
import { FormsSections } from "./sections/Forms.tsx";
import styles from "./Showcase.module.css";
import { ShowcaseSection } from "./ShowcaseSection.tsx";
import { strings } from "./strings.ts";

export type ShowcaseProps = PropsRuntime<"cs.center.view"> & InjectFace<ShowcaseInjected>;

/**
 * Draw the showcase.
 * @param props - the project view props and the theme switch; the showcase reads no project data.
 * @returns the page.
 */
export function Showcase({ setScheme }: ShowcaseProps) {
  return (
    <div className={styles.page} data-cs-kit-showcase="">
      <div className={styles.head}>
        <div>
          <h2 className={styles.title}>{strings.title}</h2>
          <p className={styles.lead}>{strings.lead}</p>
        </div>
        <div className={styles.schemes}>
          <Button
            variant="outline"
            size="sm"
            data-cs-kit-scheme="light"
            onClick={() => {
              setScheme("light");
            }}
          >
            {strings.light}
          </Button>
          <Button
            variant="outline"
            size="sm"
            data-cs-kit-scheme="dark"
            onClick={() => {
              setScheme("dark");
            }}
          >
            {strings.dark}
          </Button>
        </div>
      </div>

      <div className={styles.group}>
        <h3 className={styles.groupTitle}>{strings.groupForms}</h3>
        <FormsSections />
      </div>
      <div className={styles.group}>
        <h3 className={styles.groupTitle}>{strings.groupChoice}</h3>
        <ChoiceSections />
      </div>
      <div className={styles.group}>
        <h3 className={styles.groupTitle}>{strings.groupData}</h3>
        <DataSections />
        <ShowcaseSection name="empty-state" title="EmptyState">
          <div className={styles.sampleWide}>
            <EmptyState
              variant="inline"
              title={strings.emptyTitle}
              description={strings.emptyDescription}
              action={
                <Button variant="primary" size="sm">
                  {strings.emptyAction}
                </Button>
              }
            />
          </div>
        </ShowcaseSection>
      </div>
    </div>
  );
}
