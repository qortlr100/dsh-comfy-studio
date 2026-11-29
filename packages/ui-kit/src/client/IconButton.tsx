// A button with an icon and no text. The name is required: it is the accessible name and the
// tooltip. Spec: docs/DESIGN.md "IconButton".

import { Button, Tooltip } from "@deepseek-ai/dsh-client-ui-primitives";
import type { TooltipSide } from "@deepseek-ai/dsh-client-ui-primitives";
import type { MouseEvent, ReactNode } from "react";
import { cx } from "./cx.ts";
import styles from "./IconButton.module.css";

export interface IconButtonProps {
  /** The 16px icon. */
  icon: ReactNode;
  /** The accessible name and the tooltip text. */
  label: string;
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  /** Default `ghost`. */
  variant?: "ghost" | "outline" | "toolbar";
  /** A 36px or 28px square. Default `md`. */
  size?: "md" | "sm";
  /** Makes the button a toggle: sets `aria-pressed` and a selected background. */
  pressed?: boolean;
  disabled?: boolean;
  /** Where the tooltip appears. Default `bottom`. */
  tooltipSide?: TooltipSide;
  className?: string | undefined;
  /** Test and tooling handles, put on the button. */
  [dataAttribute: `data-${string}`]: string | undefined;
}

/**
 * Draw an icon-only button with a tooltip.
 * @param props - the icon, its name and the button's state.
 * @returns the button.
 */
export function IconButton({
  icon,
  label,
  onClick,
  variant = "ghost",
  size = "md",
  pressed,
  disabled = false,
  tooltipSide = "bottom",
  className,
  ...rest
}: IconButtonProps) {
  return (
    <Tooltip label={label} side={tooltipSide}>
      <Button
        {...rest}
        variant={variant}
        size={size}
        icon={icon}
        aria-label={label}
        aria-pressed={pressed}
        disabled={disabled}
        onClick={onClick}
        className={cx(
          styles.button,
          size === "sm" ? styles.sm : styles.md,
          pressed === true && styles.pressed,
          className,
        )}
      />
    </Tooltip>
  );
}
