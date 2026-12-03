import type { ComponentType, ReactNode } from "react";
import { buttonVariants, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, Icons } from "@wealthfolio/ui";

export interface MenuAction {
  label: string;
  icon?: ComponentType<{ className?: string }>;
  onClick: () => void;
  destructive?: boolean;
}

/** Icon-only ⋮ button that opens a keyboard-operable menu (Base UI menu: arrow keys, Enter, Escape). */
export function ActionsMenu({ label, actions, size = "icon" }: { label: string; actions: readonly MenuAction[]; size?: "icon" | "icon-sm" }): ReactNode {
  if (actions.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={buttonVariants({ variant: "ghost", size })} aria-label={label}>
        <Icons.MoreVertical className="size-4" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {actions.map((a) => (
          <DropdownMenuItem key={a.label} variant={a.destructive ? "destructive" : "default"} onClick={a.onClick}>
            {a.icon ? <a.icon className="size-4" /> : null}
            {a.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
