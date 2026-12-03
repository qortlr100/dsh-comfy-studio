/**
 * "+ 추가" popover listing existing documents, characters, locations, styles, timelines, and
 * assets, plus local file upload for placing items onto the canvas.
 */
import { useEffect, useRef } from "react";
import type { AddMenuItem, AddMenuSection } from "./graph.ts";
import styles from "./AddMenu.module.css";
import { strings } from "./strings.ts";

export interface AddMenuProps {
  sections: readonly AddMenuSection[];
  onPickItem: (item: AddMenuItem) => void;
  onUploadFiles: (files: FileList) => void;
  onClose: () => void;
}

export function AddMenu({ sections, onPickItem, onUploadFiles, onClose }: AddMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Node && menuRef.current?.contains(target) === true) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  return (
    <div
      ref={menuRef}
      className={styles.menu}
      role="menu"
      aria-label={strings.addMenu.label}
      data-cs-canvas-add-menu=""
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className={styles.topActions}>
        <button
          type="button"
          className={styles.itemBtn}
          data-cs-canvas-upload-btn=""
          onClick={() => fileInputRef.current?.click()}
        >
          <span className={styles.itemLabel}>{strings.actions.uploadFiles}</span>
        </button>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className={styles.fileInput}
          onChange={(event) => {
            if (event.target.files !== null && event.target.files.length > 0) {
              onUploadFiles(event.target.files);
              event.target.value = "";
            }
            onClose();
          }}
        />
      </div>

      <div className={styles.sections}>
        {sections.length === 0 ? (
          <p className={styles.empty}>{strings.addMenu.empty}</p>
        ) : (
          sections.map((section) => (
            <div key={section.id}>
              <div className={styles.sectionTitle}>{section.label}</div>
              {section.items.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={styles.itemBtn}
                  data-cs-add-item={item.key}
                  onClick={() => {
                    onPickItem(item);
                    onClose();
                  }}
                >
                  <span className={styles.itemLabel}>{item.label}</span>
                  {item.nodeId !== null && (
                    <span className={styles.placedBadge}>{strings.addMenu.placed}</span>
                  )}
                </button>
              ))}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
