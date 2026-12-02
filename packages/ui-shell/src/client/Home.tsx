// The page shown while no project is open: project cards with 16:9 cover thumbnails and edit
// timestamps, plus creating a new project or opening an existing project folder on disk.

import { useState } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import type { InjectFace } from "@deepseek-ai/dsh-client-ui-slots";
import { MediaThumb, cx, formatRelativeTime } from "@cs/ui-kit";
import type { ShellInjected } from "./contract.ts";
import styles from "./Center.module.css";
import { OpenProjectDialog } from "./OpenProjectDialog.tsx";
import { strings } from "./strings.ts";

export type HomeProps = Pick<InjectFace<ShellInjected>, "actions" | "useShell">;

/**
 * The home page.
 * @param props - the shell actions and state hook.
 * @returns the page.
 */
export function Home({ actions, useShell }: HomeProps) {
  const projects = useShell((state) => state.projects);
  const summaries = useShell((state) => state.projectSummaries);
  const [opening, setOpening] = useState(false);

  const sorted = projects === null ? null : projects.toSorted(newestFirst);

  return (
    <div className={cx(styles.page, styles.homePage)} data-cs-home="">
      <div className={styles.homeBody}>
        <div className={styles.homeHead}>
          <div>
            <h1 className={styles.homeTitle}>{strings.projects}</h1>
            <p className={styles.lead}>{strings.homeLead}</p>
          </div>
          <div className={styles.homeActions}>
            <Button
              variant="outline"
              onClick={() => {
                setOpening(true);
              }}
              data-cs-home-open-project=""
            >
              {strings.openExistingProject}
            </Button>
            <Button variant="primary" onClick={actions.newProject} data-cs-home-new-project="">
              {strings.newProject}
            </Button>
          </div>
        </div>
        {sorted === null ? (
          <p className={styles.note}>{strings.loadingProjects}</p>
        ) : sorted.length === 0 ? (
          <p className={styles.note} data-cs-home-empty="">
            {strings.noProjects}
          </p>
        ) : (
          <div className={styles.cards}>
            {sorted.map((project) => {
              const summary = Object.getOwnPropertyDescriptor(summaries, project.id)?.value;
              const cover = summary?.cover ?? null;
              const editedAt = summary?.edited_at ?? null;
              const metaText =
                editedAt !== null
                  ? strings.editedAt(formatRelativeTime(editedAt))
                  : strings.createdOn(new Date(project.created_at).toLocaleDateString("ko-KR"));
              return (
                <button
                  key={project.id}
                  type="button"
                  className={styles.card}
                  data-cs-project-card={project.id}
                  data-cs-project-cover={cover?.asset ?? ""}
                  onClick={() => {
                    actions.openProject(project.id);
                  }}
                >
                  <div className={styles.cardCover}>
                    <MediaThumb
                      ratio={16 / 9}
                      fit="cover"
                      kind={
                        cover === null
                          ? "file"
                          : cover.mime.startsWith("video/")
                            ? "video"
                            : "image"
                      }
                      src={
                        cover === null
                          ? null
                          : `/api/cs/asset/thumb?id=${encodeURIComponent(cover.asset)}`
                      }
                      alt={project.title}
                    />
                  </div>
                  <div className={styles.cardBody}>
                    <span className={styles.cardTitle}>{project.title}</span>
                    <span className={styles.cardMeta} data-cs-project-edited={editedAt ?? ""}>
                      {metaText}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
      {opening && (
        <OpenProjectDialog
          onOpen={actions.openExistingProject}
          onClose={() => {
            setOpening(false);
          }}
        />
      )}
    </div>
  );
}

function newestFirst(a: { created_at: string }, b: { created_at: string }): number {
  return Date.parse(b.created_at) - Date.parse(a.created_at);
}
