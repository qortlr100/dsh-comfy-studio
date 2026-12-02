// @cs/ui-kit: the parts dsh's primitives do not have, drawn with dsh's tokens. A library, not a
// plugin: each screen package bundles the parts it imports into its own browser bundle.
// Catalogue, tokens and usage: docs/DESIGN.md.

export { cx } from "./cx.ts";

// Forms: Field, TextArea, NumberField, Slider, TagInput
export { Field } from "./Field.tsx";
export type { FieldProps } from "./Field.tsx";
export { TextArea } from "./TextArea.tsx";
export type { TextAreaProps } from "./TextArea.tsx";
export { NumberField } from "./NumberField.tsx";
export type { NumberFieldProps } from "./NumberField.tsx";
export { clampNumber, parseNumber, stepNumber } from "./number-field.ts";
export { Slider } from "./Slider.tsx";
export type { SliderProps } from "./Slider.tsx";
export { TagInput } from "./TagInput.tsx";
export type { TagInputProps } from "./TagInput.tsx";
export { addTag, normalizeTag, removeTag } from "./tags.ts";

// Choice and action: Select, IconButton, ConfirmDialog, CiteButton
export { CiteButton } from "./CiteButton.tsx";
export type { CiteButtonProps } from "./CiteButton.tsx";
export { Select } from "./Select.tsx";
export type { SelectProps, SelectOption } from "./Select.tsx";
export { filterOptions } from "./select.ts";
export { IconButton } from "./IconButton.tsx";
export type { IconButtonProps } from "./IconButton.tsx";
export { ConfirmDialog } from "./ConfirmDialog.tsx";
export type { ConfirmDialogProps } from "./ConfirmDialog.tsx";
export { MediaPickerDialog } from "./MediaPickerDialog.tsx";
export type { MediaPickerDialogProps, MediaPickerItem } from "./MediaPickerDialog.tsx";

// Display: Card, Section, Table, Tree, DataList, Spinner, ProgressBar, EmptyState
export { Card, CardHeader } from "./Card.tsx";
export type { CardProps, CardHeaderProps } from "./Card.tsx";
export { Section } from "./Section.tsx";
export type { SectionProps } from "./Section.tsx";
export { Table } from "./Table.tsx";
export type { TableProps, TableColumn, TableSort } from "./Table.tsx";
export { nextSort, sortRows } from "./table.ts";
export type { SortValue } from "./table.ts";
export { Tree } from "./Tree.tsx";
export type { TreeProps, TreeNode } from "./Tree.tsx";
export { flattenTree } from "./tree.ts";
export { DataList } from "./DataList.tsx";
export type { DataListProps, DataListItem } from "./DataList.tsx";
export { Spinner } from "./Spinner.tsx";
export type { SpinnerProps } from "./Spinner.tsx";
export { ProgressBar } from "./ProgressBar.tsx";
export type { ProgressBarProps } from "./ProgressBar.tsx";
export { EmptyState } from "./EmptyState.tsx";
export type { EmptyStateProps } from "./EmptyState.tsx";
export { MediaThumb } from "./MediaThumb.tsx";
export type { MediaThumbProps, MediaKind } from "./MediaThumb.tsx";

// Formatting
export {
  formatBytes,
  formatDateTime,
  formatDimensions,
  formatDuration,
  formatRelativeTime,
} from "./format.ts";
