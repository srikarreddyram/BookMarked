import * as DialogPrimitive from "@radix-ui/react-dialog";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { clsx, type ClassValue } from "clsx";
import { Check, X } from "lucide-react";
import { forwardRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from "react";
import { Link } from "react-router-dom";
import { twMerge } from "tailwind-merge";

export const cn = (...c: ClassValue[]) => twMerge(clsx(c));

// ───────────── Buttons ─────────────

type Variant = "primary" | "outline" | "ghost" | "danger" | "link";
const VARIANT: Record<Variant, string> = {
  primary: "bg-accent text-accent-ink hover:bg-accent-strong font-medium",
  outline: "border border-line-strong text-soft hover:text-ink hover:border-muted",
  ghost: "text-muted hover:text-ink hover:bg-hover",
  danger: "border border-danger/60 text-danger hover:bg-danger hover:text-white",
  link: "text-muted hover:text-ink underline-offset-4 hover:underline px-0",
};

export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm" | "md" }>(
  function Button({ variant = "outline", size = "md", className, ...props }, ref) {
    return (
      <button
        ref={ref}
        className={cn(
          "inline-flex items-center justify-center gap-1.5 rounded-sm whitespace-nowrap transition-colors duration-150 disabled:opacity-40 disabled:pointer-events-none",
          size === "sm" ? "h-7 px-2.5 text-[12.5px]" : "h-8 px-3.5 text-[13px]",
          VARIANT[variant],
          className,
        )}
        {...props}
      />
    );
  },
);

export const IconButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean }>(
  function IconButton({ label, active, className, children, ...props }, ref) {
    return (
      <Tip text={label}>
        <button
          ref={ref}
          aria-label={label}
          className={cn(
            "inline-flex h-8 w-8 items-center justify-center rounded-sm text-muted transition-colors hover:bg-hover hover:text-ink",
            active && "text-ink bg-hover",
            className,
          )}
          {...props}
        >
          {children}
        </button>
      </Tip>
    );
  },
);

// ───────────── Inputs ─────────────

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...p }, ref) {
  return (
    <input
      ref={ref}
      className={cn(
        "h-8 w-full rounded-sm border border-line bg-elev px-2.5 text-[13px] text-ink placeholder:text-faint outline-none focus:border-line-strong",
        className,
      )}
      {...p}
    />
  );
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...p }, ref) {
  return (
    <textarea
      ref={ref}
      className={cn(
        "w-full rounded-sm border border-line bg-elev px-3 py-2 text-[14px] leading-relaxed text-ink placeholder:text-faint outline-none focus:border-line-strong",
        className,
      )}
      {...p}
    />
  );
});

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block space-y-1.5">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="block text-[12px] text-faint">{hint}</span>}
    </label>
  );
}

export function Select<T extends string | number>({
  value,
  onChange,
  options,
  className,
  "aria-label": ariaLabel,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  className?: string;
  "aria-label"?: string;
}) {
  return (
    <select
      aria-label={ariaLabel}
      value={String(value)}
      onChange={(e) => {
        const raw = e.target.value;
        const opt = options.find((o) => String(o.value) === raw);
        if (opt) onChange(opt.value);
      }}
      className={cn("h-8 rounded-sm border border-line bg-elev px-2 text-[13px] text-soft outline-none focus:border-line-strong", className)}
    >
      {options.map((o) => (
        <option key={String(o.value)} value={String(o.value)}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Checkbox({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode }) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-[13px] text-soft">
      <span
        className={cn(
          "inline-flex h-3.5 w-3.5 items-center justify-center rounded-[2px] border",
          checked ? "border-accent bg-accent text-accent-ink" : "border-line-strong",
        )}
      >
        {checked && <Check size={10} strokeWidth={3} />}
      </span>
      <input type="checkbox" className="sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

// ───────────── Overlay primitives ─────────────

export function Tip({ text, children }: { text: string; children: ReactNode }) {
  return (
    <TooltipPrimitive.Root delayDuration={400}>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          sideOffset={6}
          className="z-50 rounded-sm bg-elev-2 px-2 py-1 text-[11.5px] text-soft shadow-lg shadow-black/30 fade-in"
        >
          {text}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  wide,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/55 fade-in" />
        <DialogPrimitive.Content
          className={cn(
            "fixed left-1/2 top-[12vh] z-50 max-h-[76vh] w-[92vw] -translate-x-1/2 overflow-hidden rounded-md border border-line bg-elev shadow-2xl shadow-black/50 fade-in flex flex-col",
            wide ? "max-w-[760px]" : "max-w-[480px]",
          )}
        >
          <div className="flex items-start justify-between border-b border-line px-5 py-4">
            <div>
              <DialogPrimitive.Title className="display text-[22px]">{title}</DialogPrimitive.Title>
              {description ? (
                <DialogPrimitive.Description className="mt-1 text-[13px] text-muted">{description}</DialogPrimitive.Description>
              ) : (
                <DialogPrimitive.Description className="sr-only">{title}</DialogPrimitive.Description>
              )}
            </div>
            <DialogPrimitive.Close className="rounded-sm p-1 text-muted hover:text-ink" aria-label="Close">
              <X size={16} />
            </DialogPrimitive.Close>
          </div>
          <div className="scroll-area px-5 py-4">{children}</div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export function Confirm({
  open,
  onOpenChange,
  title,
  body,
  confirmLabel,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={title}>
      <div className="text-[13.5px] leading-relaxed text-soft">{body}</div>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button
          variant="danger"
          onClick={() => {
            onConfirm();
            onOpenChange(false);
          }}
        >
          {confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}

export const Menu = Dropdown.Root;
export const MenuTrigger = Dropdown.Trigger;
export const MenuSub = Dropdown.Sub;

export function MenuContent({ children, align = "start" }: { children: ReactNode; align?: "start" | "end" | "center" }) {
  return (
    <Dropdown.Portal>
      <Dropdown.Content align={align} sideOffset={4} className={MENU_CLASS}>
        {children}
      </Dropdown.Content>
    </Dropdown.Portal>
  );
}

export const MENU_CLASS = "z-50 min-w-[200px] rounded-sm border border-line bg-elev py-1 shadow-xl shadow-black/40 fade-in text-[13px]";
export const MENU_ITEM =
  "flex cursor-default select-none items-center gap-2 px-3 py-1.5 text-soft outline-none data-[highlighted]:bg-hover data-[highlighted]:text-ink data-[disabled]:opacity-40";

export function MenuItem({ children, onSelect, danger, disabled }: { children: ReactNode; onSelect?: () => void; danger?: boolean; disabled?: boolean }) {
  return (
    <Dropdown.Item disabled={disabled} onSelect={onSelect} className={cn(MENU_ITEM, danger && "text-danger data-[highlighted]:text-danger")}>
      {children}
    </Dropdown.Item>
  );
}

export function MenuCheck({ checked, children, onSelect }: { checked: boolean; children: ReactNode; onSelect: () => void }) {
  return (
    <Dropdown.Item
      onSelect={(e) => {
        e.preventDefault();
        onSelect();
      }}
      className={MENU_ITEM}
    >
      <span className="w-3.5">{checked && <Check size={13} className="text-accent" />}</span>
      {children}
    </Dropdown.Item>
  );
}

export function MenuSubTrigger({ children }: { children: ReactNode }) {
  return <Dropdown.SubTrigger className={MENU_ITEM}>{children}</Dropdown.SubTrigger>;
}

export function MenuSubContent({ children }: { children: ReactNode }) {
  return (
    <Dropdown.Portal>
      <Dropdown.SubContent sideOffset={4} className={cn(MENU_CLASS, "max-h-[320px] overflow-y-auto")}>
        {children}
      </Dropdown.SubContent>
    </Dropdown.Portal>
  );
}

export const MenuSeparator = () => <Dropdown.Separator className="my-1 h-px bg-line" />;
export const MenuLabel = ({ children }: { children: ReactNode }) => <Dropdown.Label className="label px-3 pb-1 pt-2">{children}</Dropdown.Label>;

// ───────────── Layout & typography ─────────────

export function PageHeader({ eyebrow, title, children, sub }: { eyebrow?: ReactNode; title: ReactNode; children?: ReactNode; sub?: ReactNode }) {
  return (
    <header className="mb-5 flex flex-wrap items-end justify-between gap-4 border-b border-line pb-3 md:mb-6">
      <div className="min-w-0">
        {eyebrow && <div className="label mb-1.5">{eyebrow}</div>}
        <h1 className="text-[22px] font-semibold tracking-[-0.015em] text-ink md:text-[26px]">{title}</h1>
        {sub && <div className="mt-1 text-[13px] text-muted">{sub}</div>}
      </div>
      {children && <div className="flex shrink-0 items-center gap-2">{children}</div>}
    </header>
  );
}

export function Section({
  title,
  action,
  children,
  className,
  note,
}: {
  title: ReactNode;
  action?: { label: string; to: string } | ReactNode;
  children: ReactNode;
  className?: string;
  note?: ReactNode;
}) {
  return (
    <section className={cn("mb-11", className)}>
      <div className="mb-4 flex items-baseline gap-3 border-b border-line pb-2">
        <h2 className="label text-soft">{title}</h2>
        {note && <span className="text-[12px] text-faint">{note}</span>}
        <div className="ml-auto">
          {action && typeof action === "object" && "to" in (action as object) ? (
            <Link to={(action as { to: string }).to} className="text-[12px] text-muted hover:text-ink">
              {(action as { label: string }).label}
            </Link>
          ) : (
            (action as ReactNode)
          )}
        </div>
      </div>
      {children}
    </section>
  );
}

export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="py-6 text-[13.5px] text-muted">
      <p className="font-serif text-[16px] italic text-muted">{children}</p>
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function Progress({ value, className }: { value: number; className?: string }) {
  return (
    <div className={cn("h-[3px] w-full bg-line", className)} role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={100}>
      <div className="h-full bg-accent transition-[width] duration-300" style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("animate-pulse rounded-xs bg-elev-2", className)} />;
}

export function Tabs<T extends string>({
  value,
  onChange,
  items,
  className,
}: {
  value: T;
  onChange: (v: T) => void;
  items: { value: T; label: ReactNode; count?: number }[];
  className?: string;
}) {
  return (
    <div className={cn("flex items-center gap-5 overflow-x-auto border-b border-line [scrollbar-width:none] md:gap-6", className)} role="tablist">
      {items.map((it) => (
        <button
          key={it.value}
          role="tab"
          aria-selected={value === it.value}
          onClick={() => onChange(it.value)}
          className={cn(
            "-mb-px shrink-0 whitespace-nowrap border-b py-2 text-[13px] transition-colors",
            value === it.value ? "border-ink text-ink" : "border-transparent text-muted hover:text-soft",
          )}
        >
          {it.label}
          {it.count != null && <span className="tabular ml-1.5 text-faint">{it.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded-[2px] border border-line-strong px-1 font-sans text-[10.5px] text-muted">{children}</kbd>;
}
