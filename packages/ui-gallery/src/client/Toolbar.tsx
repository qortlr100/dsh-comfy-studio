// The bar on top of the gallery: the review filter with counts, kind, sort and tag pickers, the
// search box and the upload button.

import {
  Button,
  IconPlusOutlineRegular,
  IconSearchOutlineRegular,
  Input,
} from "@deepseek-ai/dsh-client-ui-primitives";
import { Select, Spinner } from "@cs/ui-kit";
import type { SelectOption } from "@cs/ui-kit";
import type {
  GalleryFilter,
  GallerySort,
  KindFilter,
  ReviewCounts,
  ReviewFilter,
} from "./contract.ts";
import { strings } from "./strings.ts";
import styles from "./Toolbar.module.css";

export interface ToolbarProps {
  filter: GalleryFilter;
  /** Changes some fields of the filter. */
  onFilter: (change: Partial<GalleryFilter>) => void;
  counts: ReviewCounts;
  /** Every tag of the library; the tag picker shows only when there are some. */
  tags: readonly string[];
  /** Files being sent from this view. */
  uploading: number;
  /** Opens the file picker. */
  onUpload: () => void;
  /** Whether the narrow-viewport folder pane is open. */
  foldersOpen: boolean;
  /** Whether a specific folder filter (not all) is active. */
  folderActive: boolean;
  /** Opens or closes the narrow-viewport folder pane. */
  onToggleFolders: () => void;
}

const REVIEW_ORDER: readonly ReviewFilter[] = ["adopted", "pending", "held", "all"];

const REVIEW_LABEL: Record<ReviewFilter, string> = {
  adopted: strings.toolbar.adopted,
  pending: strings.toolbar.pending,
  held: strings.toolbar.held,
  all: strings.toolbar.all,
};

const KIND_OPTIONS: readonly SelectOption<KindFilter>[] = [
  { value: "all", label: strings.toolbar.kindAll },
  { value: "image", label: strings.toolbar.kindImage },
  { value: "video", label: strings.toolbar.kindVideo },
  { value: "audio", label: strings.toolbar.kindAudio },
  { value: "file", label: strings.toolbar.kindFile },
];

const SORT_OPTIONS: readonly SelectOption<GallerySort>[] = [
  { value: "newest", label: strings.toolbar.sortNewest },
  { value: "oldest", label: strings.toolbar.sortOldest },
  { value: "name", label: strings.toolbar.sortName },
];

/** The tag picker's value for "any tag"; a tag is lower-case text without a leading `*`. */
const ANY_TAG = "*any";

/**
 * Draw the toolbar.
 * @param props - the filter and what changes it, the counts, the tags and the upload state.
 * @returns the bar.
 */
export function Toolbar({
  filter,
  onFilter,
  counts,
  tags,
  uploading,
  onUpload,
  foldersOpen,
  folderActive,
  onToggleFolders,
}: ToolbarProps) {
  const tagOptions: SelectOption[] = [
    { value: ANY_TAG, label: strings.toolbar.tagAll },
    ...tags.map((tag) => ({ value: tag, label: tag })),
  ];
  return (
    <div className={styles.bar} data-cs-gallery-toolbar="">
      <Button
        size="sm"
        variant={foldersOpen || folderActive ? "outline" : "ghost"}
        aria-pressed={foldersOpen}
        data-cs-gallery-folders-toggle=""
        onClick={onToggleFolders}
      >
        {strings.toolbar.folders}
      </Button>
      <div className={styles.segments} role="group" aria-label={strings.toolbar.reviewLabel}>
        {REVIEW_ORDER.map((review) => (
          <Button
            key={review}
            size="sm"
            variant={filter.review === review ? "outline" : "ghost"}
            aria-pressed={filter.review === review}
            data-cs-gallery-filter={review}
            onClick={() => {
              onFilter({ review });
            }}
          >
            {REVIEW_LABEL[review]}
            <span className={styles.count}>{counts[review]}</span>
          </Button>
        ))}
      </div>
      <Select
        size="sm"
        value={filter.kind}
        options={KIND_OPTIONS}
        aria-label={strings.toolbar.kindLabel}
        data-cs-gallery-kind=""
        onChange={(kind) => {
          onFilter({ kind });
        }}
      />
      <Select
        size="sm"
        value={filter.sort}
        options={SORT_OPTIONS}
        aria-label={strings.toolbar.sortLabel}
        data-cs-gallery-sort=""
        onChange={(sort) => {
          onFilter({ sort });
        }}
      />
      {tags.length > 0 && (
        <Select
          size="sm"
          value={filter.tag ?? ANY_TAG}
          options={tagOptions}
          aria-label={strings.toolbar.tagLabel}
          data-cs-gallery-tag=""
          onChange={(tag) => {
            onFilter({ tag: tag === ANY_TAG ? null : tag });
          }}
        />
      )}
      <Input
        className={styles.search}
        icon={<IconSearchOutlineRegular />}
        type="search"
        value={filter.query}
        placeholder={strings.toolbar.searchPlaceholder}
        aria-label={strings.toolbar.searchLabel}
        data-cs-gallery-search=""
        onChange={(event) => {
          onFilter({ query: event.target.value });
        }}
      />
      <span className={styles.spacer} />
      {uploading > 0 && (
        <span className={styles.uploading} data-cs-gallery-uploading="">
          <Spinner size={14} label={strings.toolbar.uploading} />
          {strings.toolbar.uploading}
        </span>
      )}
      <Button
        size="sm"
        variant="outline"
        icon={<IconPlusOutlineRegular />}
        data-cs-gallery-upload=""
        onClick={onUpload}
      >
        {strings.toolbar.upload}
      </Button>
    </div>
  );
}
