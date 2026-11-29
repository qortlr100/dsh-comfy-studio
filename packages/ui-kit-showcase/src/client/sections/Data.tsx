// Showcase sections of the display parts: Card, Section, Table, Tree, DataList, Spinner,
// ProgressBar.

import {
  Button,
  Checkbox,
  IconFolderCloseRegular,
  IconPlusOutlineRegular,
  Tag,
} from "@deepseek-ai/dsh-client-ui-primitives";
import {
  Card,
  CardHeader,
  DataList,
  MediaPickerDialog,
  MediaThumb,
  ProgressBar,
  Section,
  Spinner,
  Table,
  Tree,
  cx,
  formatBytes,
  formatDateTime,
  formatDimensions,
  formatDuration,
  sortRows,
} from "@cs/ui-kit";
import type { TableColumn, TableSort, TreeNode } from "@cs/ui-kit";
import { useState } from "react";
import styles from "../Showcase.module.css";
import local from "./Data.module.css";
import { SampleValue, ShowcaseSection } from "../ShowcaseSection.tsx";
import { strings } from "../strings.ts";

const text = strings.data;

interface AssetRow {
  id: string;
  name: string;
  kind: string;
  size: number | null;
}

const COLUMNS: readonly TableColumn<AssetRow>[] = [
  { id: "name", header: text.tableName, cell: (row) => row.name, sortable: true },
  { id: "kind", header: text.tableKind, cell: (row) => row.kind, width: "100px" },
  {
    id: "size",
    header: text.tableSize,
    cell: (row) => (row.size == null ? "" : row.size),
    width: "120px",
    align: "end",
    sortable: true,
  },
];

const TREE_NODES: readonly TreeNode[] = [
  {
    id: "root",
    label: text.treeNodes.root,
    icon: <IconFolderCloseRegular size={16} />,
    count: 12,
    children: [
      {
        id: "images",
        label: text.treeNodes.images,
        icon: <IconFolderCloseRegular size={16} />,
        count: 8,
        children: [
          { id: "portraits", label: text.treeNodes.portraits, count: 5 },
          { id: "landscapes", label: text.treeNodes.landscapes, count: 3 },
        ],
      },
      {
        id: "videos",
        label: text.treeNodes.videos,
        icon: <IconFolderCloseRegular size={16} />,
        count: 3,
        children: [{ id: "drafts", label: text.treeNodes.drafts, count: 3 }],
      },
      { id: "sounds", label: text.treeNodes.sounds, count: 1, disabled: true },
    ],
  },
];

function CardSection() {
  const [selected, setSelected] = useState(false);
  return (
    <ShowcaseSection name="card" title="Card">
      <div className={styles.sample}>
        <Card>{text.cardPlainBody}</Card>
      </div>
      <div className={styles.sample}>
        <Card padding="sm">
          <CardHeader
            title={text.cardHeaderTitle}
            description={text.cardHeaderDescription}
            actions={
              <Button variant="outline" size="sm">
                {text.cardAction}
              </Button>
            }
          />
          {text.cardPlainBody}
        </Card>
      </div>
      <div className={styles.sample}>
        <Card
          interactive
          selected={selected}
          data-cs-kit-sample="card"
          onClick={() => {
            setSelected((value) => !value);
          }}
        >
          {text.cardInteractive}
        </Card>
        <SampleValue name="card-selected">{text.cardSelectedValue(selected)}</SampleValue>
      </div>
    </ShowcaseSection>
  );
}

function SectionSection() {
  return (
    <ShowcaseSection name="section" title="Section">
      <div className={styles.sampleWide}>
        <Section
          title={text.sectionTitle}
          description={text.sectionDescription}
          actions={
            <Button variant="outline" size="sm">
              {text.sectionAction}
            </Button>
          }
        >
          {text.sectionBody}
        </Section>
      </div>
    </ShowcaseSection>
  );
}

function TableSection() {
  const [sort, setSort] = useState<TableSort | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const rows = sortRows(text.tableRows, sort, (row, column) =>
    column === "name" ? row.name : row.size,
  );
  return (
    <ShowcaseSection name="table" title="Table">
      <div className={styles.sampleWide}>
        <Table
          columns={COLUMNS}
          rows={rows}
          rowKey={(row) => row.id}
          aria-label={text.tableLabel}
          sort={sort}
          onSortChange={setSort}
          selectedKey={selectedKey}
          onRowClick={(row) => {
            setSelectedKey(row.id);
          }}
          data-cs-kit-sample="table"
        />
        <SampleValue name="table-sort">
          {sort == null ? "-" : `${sort.column}:${sort.direction}`}
        </SampleValue>
        <SampleValue name="table-selected">{selectedKey ?? "-"}</SampleValue>
      </div>
      <div className={styles.sampleWide}>
        <Table
          columns={COLUMNS}
          rows={[]}
          rowKey={(row) => row.id}
          aria-label={text.tableEmptyLabel}
          dense
          data-cs-kit-sample="table-empty"
        />
      </div>
    </ShowcaseSection>
  );
}

function TreeSection() {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<string[]>(["root"]);
  return (
    <ShowcaseSection name="tree" title="Tree">
      <div className={cx(styles.sample, local.treeSample)}>
        <Tree
          nodes={TREE_NODES}
          aria-label={text.treeLabel}
          selectedId={selectedId}
          onSelect={setSelectedId}
          expandedIds={expandedIds}
          onExpandedChange={setExpandedIds}
          renderActions={(node) =>
            node.id === "images" ? (
              <Button
                variant="ghost"
                size="sm"
                aria-label={text.treeAction}
                data-cs-tree-action={node.id}
              >
                <IconPlusOutlineRegular size={12} />
              </Button>
            ) : null
          }
          data-cs-kit-sample="tree"
        />
        <SampleValue name="tree-selected">{selectedId ?? "-"}</SampleValue>
        <SampleValue name="tree-expanded">{expandedIds.join(",")}</SampleValue>
      </div>
    </ShowcaseSection>
  );
}

function DataListSection() {
  return (
    <ShowcaseSection name="data-list" title="DataList">
      <div className={styles.sample}>
        <DataList items={text.dataListItems} />
      </div>
      <div className={styles.sample}>
        <DataList items={text.dataListItems} layout="stack" />
      </div>
    </ShowcaseSection>
  );
}

function SpinnerSection() {
  return (
    <ShowcaseSection name="spinner" title="Spinner">
      <Spinner size={14} label={text.spinnerLabel} />
      <Spinner size={16} />
      <Spinner size={20} />
    </ShowcaseSection>
  );
}

function ProgressSection() {
  const [value, setValue] = useState(0.2);
  return (
    <ShowcaseSection name="progress-bar" title="ProgressBar">
      <div className={cx(styles.sample, local.bar)}>
        <ProgressBar value={value} label={text.progressLabel} data-cs-kit-sample="progress" />
        <Button
          variant="outline"
          size="sm"
          data-cs-kit-sample="progress-raise"
          onClick={() => {
            setValue((current) => Math.min(1, current + 0.1));
          }}
        >
          {text.progressRaise}
        </Button>
        <SampleValue name="progress-value">{Math.round(value * 100)}</SampleValue>
      </div>
      <div className={cx(styles.sample, local.bar)}>
        <ProgressBar
          label={text.progressIndeterminate}
          data-cs-kit-sample="progress-indeterminate"
        />
      </div>
      <div className={cx(styles.sample, local.bar)}>
        <ProgressBar value={1} tone="success" label={text.progressSuccess} />
        <ProgressBar value={0.6} tone="error" label={text.progressError} />
      </div>
    </ShowcaseSection>
  );
}

// A 4 x 4 blue PNG, so the section needs no network.
const SAMPLE_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGOI6nkGRwzEcQDjEhzBDV5D2gAAAABJRU5ErkJggg==";
// Bytes that are not an image: the load fails without a network error in the console.
const BROKEN_PNG = "data:image/png;base64,AAAA";

function MediaThumbSection() {
  const [selected, setSelected] = useState(false);
  const [checked, setChecked] = useState(false);
  return (
    <ShowcaseSection name="media-thumb" title="MediaThumb">
      <div className={cx(styles.sample, local.thumb)}>
        <MediaThumb
          kind="image"
          src={SAMPLE_PNG}
          alt={text.thumbImage}
          data-cs-kit-sample="thumb-image"
        />
      </div>
      <div className={cx(styles.sample, local.thumb)}>
        <MediaThumb
          kind="image"
          src={BROKEN_PNG}
          alt={text.thumbBroken}
          data-cs-kit-sample="thumb-broken"
        />
      </div>
      <div className={cx(styles.sample, local.thumb)}>
        <MediaThumb
          kind="video"
          alt={text.thumbVideo}
          durationSec={65}
          data-cs-kit-sample="thumb-video"
        />
      </div>
      <div className={cx(styles.sample, local.thumb)}>
        <MediaThumb
          kind="video"
          src={SAMPLE_PNG}
          alt={text.thumbVideoPreview}
          durationSec={3723}
          data-cs-kit-sample="thumb-video-preview"
        />
      </div>
      <div className={cx(styles.sample, local.thumb)}>
        <MediaThumb kind="audio" alt={text.thumbAudio} durationSec={7} />
      </div>
      <div className={cx(styles.sample, local.thumb)}>
        <MediaThumb kind="file" alt={text.thumbFile} />
      </div>
      <div className={cx(styles.sample, local.thumb)}>
        <MediaThumb kind="image" src={SAMPLE_PNG} alt={text.thumbSelected} selected />
      </div>
      <div className={cx(styles.sample, local.thumbWide)}>
        <MediaThumb
          kind="image"
          src={SAMPLE_PNG}
          alt={text.thumbWide}
          ratio={16 / 9}
          fit="contain"
        />
      </div>
      <div className={cx(styles.sample, local.thumb)}>
        <MediaThumb
          kind="image"
          src={SAMPLE_PNG}
          alt={text.thumbDecorated}
          badge={<Tag tone="success">{text.thumbBadge}</Tag>}
          corner={<Checkbox checked={checked} label={text.thumbCheck} onChange={setChecked} />}
          selected={selected}
          onClick={() => {
            setSelected((value) => !value);
          }}
          data-cs-kit-sample="thumb-clickable"
        />
        <SampleValue name="media-thumb-selected">{text.cardSelectedValue(selected)}</SampleValue>
        <SampleValue name="media-thumb-checked">{text.thumbCheckedValue(checked)}</SampleValue>
      </div>
    </ShowcaseSection>
  );
}

function MediaPickerSection() {
  const [open, setOpen] = useState<"single" | "multiple" | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const items = text.pickerItems.map((item) => ({
    id: item.id,
    name: item.name,
    kind: item.kind,
    thumbUrl: item.kind === "image" ? SAMPLE_PNG : null,
  }));
  return (
    <ShowcaseSection name="media-picker" title="MediaPickerDialog">
      <div className={styles.sample} data-cs-kit-sample="media-picker">
        <div>
          <Button
            data-cs-picker-open="single"
            onClick={() => {
              setOpen("single");
            }}
          >
            {text.pickerOpenSingle}
          </Button>{" "}
          <Button
            data-cs-picker-open="multiple"
            onClick={() => {
              setOpen("multiple");
            }}
          >
            {text.pickerOpenMultiple}
          </Button>
        </div>
        <SampleValue name="media-picker-picked">{picked.join(",") || "-"}</SampleValue>
      </div>
      <MediaPickerDialog
        open={open !== null}
        title={text.pickerTitle}
        items={items}
        multiple={open === "multiple"}
        max={2}
        onPick={(ids) => {
          setPicked(ids);
          setOpen(null);
        }}
        onClose={() => {
          setOpen(null);
        }}
      />
    </ShowcaseSection>
  );
}

function FormatSection() {
  return (
    <ShowcaseSection name="format" title="format">
      <div className={styles.sample}>
        <SampleValue name="format-bytes">
          {[512, 1536, 2 * 1024 * 1024, null].map((value) => formatBytes(value)).join(" | ")}
        </SampleValue>
        <SampleValue name="format-duration">
          {[7, 65, 3723, null].map((value) => formatDuration(value)).join(" | ")}
        </SampleValue>
        <SampleValue name="format-datetime">
          {formatDateTime(new Date(2026, 10, 29, 14, 5).toISOString())}
        </SampleValue>
        <SampleValue name="format-dimensions">{formatDimensions(1024, 768)}</SampleValue>
      </div>
    </ShowcaseSection>
  );
}

/**
 * Draw the display parts with their states.
 * @returns the sections.
 */
export function DataSections() {
  return (
    <>
      <CardSection />
      <SectionSection />
      <TableSection />
      <TreeSection />
      <DataListSection />
      <SpinnerSection />
      <ProgressSection />
      <MediaThumbSection />
      <MediaPickerSection />
      <FormatSection />
    </>
  );
}
