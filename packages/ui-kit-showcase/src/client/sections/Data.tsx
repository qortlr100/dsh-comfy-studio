// Showcase sections of the display parts: Card, Section, Table, Tree, DataList, Spinner,
// ProgressBar.

import {
  Button,
  IconFolderCloseRegular,
  IconPlusOutlineRegular,
} from "@deepseek-ai/dsh-client-ui-primitives";
import {
  Card,
  CardHeader,
  DataList,
  ProgressBar,
  Section,
  Spinner,
  Table,
  Tree,
  cx,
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
    </>
  );
}
