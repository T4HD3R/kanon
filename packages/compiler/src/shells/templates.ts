import type { SurfaceArchetype, TopologyPreset } from "@kanon-ui/core";

export interface ShellTemplateSpec {
  shellId: string;
  componentName: string;
  defaultFileName: string;
  surface: SurfaceArchetype;
  defaultTopology: TopologyPreset;
  requiredSlots: readonly string[];
  lockedRootClasses: readonly string[];
  renderTsxSource: (canonId: string) => string;
}

export const DESKTOP_WINDOW_SHELL_TEMPLATE: ShellTemplateSpec = {
  shellId: "desktop-window-shell",
  componentName: "DesktopWindowShell",
  defaultFileName: "desktop-window-shell.tsx",
  surface: "desktop-app",
  defaultTopology: "rail-sidebar-canvas-inspector",
  requiredSlots: ["Titlebar", "Body", "Sidebar", "Canvas", "StatusBar"],
  lockedRootClasses: ["h-dvh", "w-screen", "overflow-hidden", "select-none"],
  renderTsxSource: (
    canonId: string,
  ) => `// @kanon-lock shell=desktop-window-shell surface=desktop-app canon=${canonId} version=1
import * as React from "react";

function cx(...classes: Array<string | undefined | false | null>): string {
  return classes.filter(Boolean).join(" ");
}

export interface DesktopWindowShellProps extends React.HTMLAttributes<HTMLDivElement> {
  children: React.ReactNode;
}

function Root({ className, children, ...props }: DesktopWindowShellProps): React.JSX.Element {
  return (
    <div
      data-kanon-shell="desktop-window-shell"
      className={cx(
        "flex h-dvh w-screen flex-col overflow-hidden bg-background font-sans text-[13px] text-foreground antialiased select-none",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

export interface TitlebarProps extends React.HTMLAttributes<HTMLElement> {
  macosTrafficLightInset?: boolean | undefined;
  leading?: React.ReactNode | undefined;
  center?: React.ReactNode | undefined;
  trailing?: React.ReactNode | undefined;
}

function Titlebar({
  macosTrafficLightInset = true,
  leading,
  center,
  trailing,
  className,
  ...props
}: TitlebarProps): React.JSX.Element {
  return (
    <header
      data-kanon-slot="Titlebar"
      className={cx(
        "flex h-[38px] shrink-0 items-center justify-between border-b border-border bg-surface-1 px-3 [-webkit-app-region:drag]",
        macosTrafficLightInset && "pl-[76px]",
        className,
      )}
      {...props}
    >
      <div className="flex min-w-0 items-center gap-2 [-webkit-app-region:no-drag]">{leading}</div>
      <div className="flex min-w-0 items-center justify-center [-webkit-app-region:no-drag]">
        {center}
      </div>
      <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
        {trailing}
      </div>
    </header>
  );
}

function Body({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  return (
    <div
      data-kanon-slot="Body"
      className={cx("flex min-h-0 flex-1 overflow-hidden", className)}
      {...props}
    >
      {children}
    </div>
  );
}

function Rail({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLElement>): React.JSX.Element {
  return (
    <nav
      aria-label="Activity Rail"
      data-kanon-slot="Rail"
      className={cx(
        "flex w-12 shrink-0 flex-col items-center justify-between border-r border-border bg-surface-1 py-2",
        className,
      )}
      {...props}
    >
      {children}
    </nav>
  );
}

function Sidebar({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLElement>): React.JSX.Element {
  return (
    <aside
      aria-label="Primary Sidebar"
      data-kanon-slot="Sidebar"
      className={cx(
        "flex w-60 shrink-0 flex-col overflow-y-auto border-r border-border bg-surface-1/85 backdrop-blur-xl",
        className,
      )}
      {...props}
    >
      {children}
    </aside>
  );
}

function Canvas({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLElement>): React.JSX.Element {
  return (
    <main
      data-kanon-slot="Canvas"
      className={cx(
        "flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-background select-text",
        className,
      )}
      {...props}
    >
      {children}
    </main>
  );
}

function Inspector({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLElement>): React.JSX.Element {
  return (
    <aside
      aria-label="Inspector"
      data-kanon-slot="Inspector"
      className={cx(
        "flex w-72 shrink-0 flex-col overflow-y-auto border-l border-border bg-surface-1",
        className,
      )}
      {...props}
    >
      {children}
    </aside>
  );
}

function StatusBar({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLElement>): React.JSX.Element {
  return (
    <footer
      data-kanon-slot="StatusBar"
      className={cx(
        "flex h-[22px] shrink-0 items-center justify-between border-t border-border bg-surface-1 px-3 font-mono text-[11px] tabular-nums text-muted-foreground",
        className,
      )}
      {...props}
    >
      {children}
    </footer>
  );
}

export const DesktopWindowShell = Object.assign(Root, {
  Titlebar,
  Body,
  Rail,
  Sidebar,
  Canvas,
  Inspector,
  StatusBar,
});
`,
};

export const DENSE_WORKSPACE_SHELL_TEMPLATE: ShellTemplateSpec = {
  shellId: "dense-workspace-shell",
  componentName: "DenseWorkspaceShell",
  defaultFileName: "dense-workspace-shell.tsx",
  surface: "dense-workspace",
  defaultTopology: "sidebar-master-detail",
  requiredSlots: ["Sidebar", "Stage", "CommandHeader", "SplitView", "MasterPane", "DetailPane"],
  lockedRootClasses: ["h-dvh", "w-full", "overflow-hidden"],
  renderTsxSource: (
    canonId: string,
  ) => `// @kanon-lock shell=dense-workspace-shell surface=dense-workspace canon=${canonId} version=1
import * as React from "react";

function cx(...classes: Array<string | undefined | false | null>): string {
  return classes.filter(Boolean).join(" ");
}

function Root({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  return (
    <div
      data-kanon-shell="dense-workspace-shell"
      className={cx(
        "flex h-dvh w-full overflow-hidden bg-background font-sans text-[13px] text-foreground antialiased",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

function Sidebar({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLElement>): React.JSX.Element {
  return (
    <aside
      aria-label="Workspace Navigation"
      data-kanon-slot="Sidebar"
      className={cx(
        "flex w-56 shrink-0 flex-col overflow-y-auto border-r border-border bg-surface-1",
        className,
      )}
      {...props}
    >
      {children}
    </aside>
  );
}

function Stage({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  return (
    <div
      data-kanon-slot="Stage"
      className={cx("flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden", className)}
      {...props}
    >
      {children}
    </div>
  );
}

function CommandHeader({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLElement>): React.JSX.Element {
  return (
    <header
      data-kanon-slot="CommandHeader"
      className={cx(
        "flex h-10 shrink-0 items-center justify-between border-b border-border bg-background px-4",
        className,
      )}
      {...props}
    >
      {children}
    </header>
  );
}

function SplitView({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  return (
    <div
      data-kanon-slot="SplitView"
      className={cx("flex min-h-0 flex-1 overflow-hidden", className)}
      {...props}
    >
      {children}
    </div>
  );
}

function MasterPane({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLElement>): React.JSX.Element {
  return (
    <section
      aria-label="Master List"
      data-kanon-slot="MasterPane"
      className={cx("w-80 shrink-0 overflow-y-auto border-r border-border bg-background", className)}
      {...props}
    >
      {children}
    </section>
  );
}

function DetailPane({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLElement>): React.JSX.Element {
  return (
    <main
      data-kanon-slot="DetailPane"
      className={cx("min-h-0 min-w-0 flex-1 overflow-y-auto bg-background", className)}
      {...props}
    >
      {children}
    </main>
  );
}

export const DenseWorkspaceShell = Object.assign(Root, {
  Sidebar,
  Stage,
  CommandHeader,
  SplitView,
  MasterPane,
  DetailPane,
});
`,
};

export const MOBILE_TAB_SHEET_SHELL_TEMPLATE: ShellTemplateSpec = {
  shellId: "mobile-tab-sheet-shell",
  componentName: "MobileTabSheetShell",
  defaultFileName: "mobile-tab-sheet-shell.tsx",
  surface: "mobile-app",
  defaultTopology: "mobile-tab-stack-sheet",
  requiredSlots: ["SafeHeader", "Viewport", "ThumbTabBar", "TabItem"],
  lockedRootClasses: ["h-dvh", "w-full", "overflow-hidden", "overscroll-none"],
  renderTsxSource: (
    canonId: string,
  ) => `// @kanon-lock shell=mobile-tab-sheet-shell surface=mobile-app canon=${canonId} version=1
import * as React from "react";

function cx(...classes: Array<string | undefined | false | null>): string {
  return classes.filter(Boolean).join(" ");
}

function Root({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  return (
    <div
      data-kanon-shell="mobile-tab-sheet-shell"
      className={cx(
        "mx-auto flex h-dvh w-full flex-col overflow-hidden overscroll-none bg-background font-sans text-[16px] text-foreground antialiased",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

function SafeHeader({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLElement>): React.JSX.Element {
  return (
    <header
      data-kanon-slot="SafeHeader"
      className={cx(
        "shrink-0 border-b border-border bg-surface-1/90 pt-[env(safe-area-inset-top)] backdrop-blur-lg",
        className,
      )}
      {...props}
    >
      <div className="flex h-12 items-center justify-between px-4">{children}</div>
    </header>
  );
}

function Viewport({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLElement>): React.JSX.Element {
  return (
    <main
      data-kanon-slot="Viewport"
      className={cx(
        "min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-4 py-3",
        className,
      )}
      {...props}
    >
      {children}
    </main>
  );
}

function BottomSheet({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLElement>): React.JSX.Element {
  return (
    <section
      aria-label="Action Sheet"
      data-kanon-slot="BottomSheet"
      className={cx(
        "shrink-0 rounded-t-2xl border-t border-border bg-surface-floating px-4 pt-2 pb-[calc(0.75rem+env(safe-area-inset-bottom))]",
        className,
      )}
      {...props}
    >
      <div className="mx-auto mb-2 h-1 w-9 rounded-full bg-border-strong" />
      {children}
    </section>
  );
}

function ThumbTabBar({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLElement>): React.JSX.Element {
  return (
    <nav
      aria-label="Primary Bottom Tabs"
      data-kanon-slot="ThumbTabBar"
      className={cx(
        "grid shrink-0 auto-cols-fr grid-flow-col border-t border-border bg-surface-1/95 px-2 pb-[env(safe-area-inset-bottom)] backdrop-blur-lg",
        className,
      )}
      {...props}
    >
      {children}
    </nav>
  );
}

export interface TabItemProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean | undefined;
  icon?: React.ReactNode | undefined;
  label: string;
}

function TabItem({
  active = false,
  icon,
  label,
  className,
  ...props
}: TabItemProps): React.JSX.Element {
  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      data-kanon-slot="TabItem"
      className={cx(
        "flex min-h-11 min-w-11 flex-col items-center justify-center gap-0.5 py-1 text-[11px] font-medium transition-colors",
        active ? "text-primary" : "text-muted-foreground",
        className,
      )}
      {...props}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}

export const MobileTabSheetShell = Object.assign(Root, {
  SafeHeader,
  Viewport,
  BottomSheet,
  ThumbTabBar,
  TabItem,
});
`,
};

export const SWISS_EDITORIAL_SHELL_TEMPLATE: ShellTemplateSpec = {
  shellId: "swiss-editorial-shell",
  componentName: "SwissEditorialShell",
  defaultFileName: "swiss-editorial-shell.tsx",
  surface: "editorial-web",
  defaultTopology: "editorial-asymmetric-grid",
  requiredSlots: ["Masthead", "GridStage", "IndexRail", "PrimaryColumn", "Colophon"],
  lockedRootClasses: ["min-h-dvh", "w-full", "overflow-x-clip"],
  renderTsxSource: (
    canonId: string,
  ) => `// @kanon-lock shell=swiss-editorial-shell surface=editorial-web canon=${canonId} version=1
import * as React from "react";

function cx(...classes: Array<string | undefined | false | null>): string {
  return classes.filter(Boolean).join(" ");
}

function Root({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  return (
    <div
      data-kanon-shell="swiss-editorial-shell"
      className={cx(
        "min-h-dvh w-full overflow-x-clip bg-background font-sans text-[15.5px] text-foreground antialiased",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

function Masthead({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLElement>): React.JSX.Element {
  return (
    <header
      data-kanon-slot="Masthead"
      className={cx("border-b border-border-strong px-6 py-4", className)}
      {...props}
    >
      {children}
    </header>
  );
}

function GridStage({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  return (
    <div
      data-kanon-slot="GridStage"
      className={cx(
        "mx-auto grid max-w-[1360px] grid-cols-1 border-x border-border lg:grid-cols-12",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

function IndexRail({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLElement>): React.JSX.Element {
  return (
    <aside
      aria-label="Editorial Index"
      data-kanon-slot="IndexRail"
      className={cx(
        "border-b border-border p-6 lg:col-span-3 lg:border-r lg:border-b-0",
        className,
      )}
      {...props}
    >
      {children}
    </aside>
  );
}

function PrimaryColumn({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLElement>): React.JSX.Element {
  return (
    <main
      data-kanon-slot="PrimaryColumn"
      className={cx("p-6 lg:col-span-9 lg:p-10", className)}
      {...props}
    >
      {children}
    </main>
  );
}

function Colophon({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLElement>): React.JSX.Element {
  return (
    <footer
      data-kanon-slot="Colophon"
      className={cx(
        "border-t border-border-strong px-6 py-8 text-xs tabular-nums text-muted-foreground",
        className,
      )}
      {...props}
    >
      {children}
    </footer>
  );
}

export const SwissEditorialShell = Object.assign(Root, {
  Masthead,
  GridStage,
  IndexRail,
  PrimaryColumn,
  Colophon,
});
`,
};

export const SHELL_TEMPLATES_BY_SURFACE: ReadonlyMap<SurfaceArchetype, ShellTemplateSpec> = new Map(
  [
    ["desktop-app", DESKTOP_WINDOW_SHELL_TEMPLATE],
    ["dense-workspace", DENSE_WORKSPACE_SHELL_TEMPLATE],
    ["mobile-app", MOBILE_TAB_SHEET_SHELL_TEMPLATE],
    ["editorial-web", SWISS_EDITORIAL_SHELL_TEMPLATE],
  ],
);

export function getShellTemplateForSurface(surface: SurfaceArchetype): ShellTemplateSpec {
  return SHELL_TEMPLATES_BY_SURFACE.get(surface) ?? DENSE_WORKSPACE_SHELL_TEMPLATE;
}
