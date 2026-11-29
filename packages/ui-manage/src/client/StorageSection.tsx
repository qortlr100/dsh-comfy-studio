// The storage section: whether a bucket is set up, where copies go, the connection check, the
// copy button and the project's last copy job with its progress.

import { Button, Tag } from "@deepseek-ai/dsh-client-ui-primitives";
import { DataList, ProgressBar, Section, Spinner, formatBytes, formatDateTime } from "@cs/ui-kit";
import type { DataListItem } from "@cs/ui-kit";
import type { MirrorJob } from "@cs/storage/types";
import type { StorageControl, StorageViewState } from "./contract.ts";
import { jobOf, jobProgress, targetText } from "./model.ts";
import styles from "./StorageSection.module.css";
import { strings } from "./strings.ts";

export interface StorageSectionProps {
  projectId: string;
  storage: StorageViewState;
  control: Pick<StorageControl, "reload" | "check" | "mirror">;
}

const STATUS_TONE = { running: "info", done: "success", failed: "danger" } as const;

/**
 * Draw one copy job.
 * @param props - the job.
 * @returns the job's facts.
 */
function Job({ job }: { job: MirrorJob }) {
  const progress = jobProgress(job);
  const facts: DataListItem[] = [
    { label: strings.storage.started, value: formatDateTime(job.started_at) },
    ...(job.finished_at === null
      ? []
      : [{ label: strings.storage.finished, value: formatDateTime(job.finished_at) }]),
    { label: strings.storage.total, value: String(job.total) },
    { label: strings.storage.uploaded, value: String(job.uploaded) },
    { label: strings.storage.skipped, value: String(job.skipped) },
    { label: strings.storage.failedCount, value: String(job.failed) },
    { label: strings.storage.bytes, value: formatBytes(job.bytes) },
  ];
  return (
    <div className={styles.job} data-cs-manage-job={job.status}>
      <div className={styles.jobHead}>
        <span className={styles.jobTitle}>{strings.storage.job}</span>
        <Tag tone={STATUS_TONE[job.status]}>{strings.storage.status[job.status]}</Tag>
      </div>
      {job.status === "running" && (
        <ProgressBar
          value={progress ?? undefined}
          label={strings.storage.status.running}
          data-cs-manage-job-progress=""
        />
      )}
      <DataList items={facts} data-cs-manage-job-facts="" />
      {job.error !== null && (
        <div className={styles.error} data-cs-manage-job-error="">
          {strings.storage.error}: {job.error}
        </div>
      )}
      {job.failures.length > 0 && (
        <div className={styles.failures}>
          <div className={styles.failuresTitle}>{strings.storage.failures}</div>
          <ul className={styles.failureList} data-cs-manage-job-failures="">
            {job.failures.map((failure) => (
              <li key={failure.path} className={styles.failure}>
                <code>{failure.path}</code> {failure.message}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/**
 * Draw the storage section.
 * @param props - the open project, the storage state and the controls.
 * @returns the section.
 */
export function StorageSection({ projectId, storage, control }: StorageSectionProps) {
  const { status } = storage;
  let body;
  if (status === null) {
    body =
      storage.phase === "failed" ? (
        <div className={styles.line}>
          <span className={styles.error}>
            {strings.storage.failed}
            {storage.error === null ? "" : `: ${storage.error}`}
          </span>
          <Button
            size="sm"
            variant="outline"
            data-cs-manage-storage-retry=""
            onClick={control.reload}
          >
            {strings.storage.retry}
          </Button>
        </div>
      ) : (
        <Spinner label={strings.storage.loading} />
      );
  } else if (!status.configured) {
    body = (
      <p className={styles.muted} data-cs-manage-storage-off="">
        {strings.storage.notConfigured}
      </p>
    );
  } else {
    const job = jobOf(status, projectId);
    const { result } = storage.check;
    body = (
      <div className={styles.configured} data-cs-manage-storage-on="">
        {status.target !== null && (
          <DataList
            items={[{ label: strings.storage.target, value: targetText(status.target) }]}
            data-cs-manage-storage-target=""
          />
        )}
        <div className={styles.buttons}>
          <Button
            size="sm"
            variant="outline"
            disabled={storage.check.running}
            data-cs-manage-storage-check=""
            onClick={() => {
              control.check().catch(() => undefined);
            }}
          >
            {storage.check.running ? strings.storage.checking : strings.storage.check}
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={storage.starting || job?.status === "running"}
            data-cs-manage-storage-mirror=""
            onClick={() => {
              control.mirror().catch(() => undefined);
            }}
          >
            {storage.starting || job?.status === "running"
              ? strings.storage.mirroring
              : strings.storage.mirror}
          </Button>
        </div>
        {result !== null && (
          <p
            className={result.ok ? styles.ok : styles.error}
            role="status"
            data-cs-manage-storage-check-result={result.ok ? "ok" : (result.failed ?? "failed")}
          >
            {result.ok
              ? strings.storage.checkOk
              : strings.storage.checkFailed(
                  result.failed === null ? "" : strings.storage.steps[result.failed],
                  result.message,
                )}
          </p>
        )}
        {job === null ? (
          <p className={styles.muted} data-cs-manage-job-none="">
            {strings.storage.noJob}
          </p>
        ) : (
          <Job job={job} />
        )}
        {storage.error !== null && (
          <div className={styles.line}>
            <span className={styles.error} data-cs-manage-storage-error="">
              {storage.error}
            </span>
            <Button
              size="sm"
              variant="outline"
              data-cs-manage-storage-retry=""
              onClick={control.reload}
            >
              {strings.storage.retry}
            </Button>
          </div>
        )}
      </div>
    );
  }
  return (
    <Section
      title={strings.storage.title}
      description={strings.storage.description}
      data-cs-manage-section="storage"
    >
      {body}
    </Section>
  );
}
