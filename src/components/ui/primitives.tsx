import React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../utils/format';

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg text-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F57C00] focus-visible:ring-offset-1 disabled:pointer-events-none disabled:opacity-50 cursor-pointer shrink-0',
  {
    variants: {
      variant: {
        default: 'bg-[#F57C00] text-white hover:bg-[#E66F00] shadow-xs',
        secondary: 'bg-white text-[#171717] border border-[#E5E7EB] hover:bg-[#F8FAFC]',
        ghost: 'text-[#525252] hover:bg-[#F1F5F9] hover:text-[#171717]',
        destructive: 'bg-[#DC2626] text-white hover:bg-[#B91C1C]',
        outlineDestructive: 'bg-white text-[#DC2626] border border-[#FECACA] hover:bg-[#FEF2F2]',
      },
      size: {
        default: 'h-10 px-4 py-2',
        sm: 'h-9 px-3 text-xs',
        lg: 'h-11 px-5 text-sm',
        icon: 'h-10 w-10',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, ...props }, ref) => (
    <button
      ref={ref}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  )
);
Button.displayName = 'Button';

export function Card({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        'bg-white rounded-xl border border-[#E5E7EB] shadow-[0_1px_2px_rgba(15,23,42,0.04)]',
        className
      )}
    >
      {children}
    </div>
  );
}

export const Input = React.forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement>
>(({ className, ...props }, ref) => (
  <input
    ref={ref}
    className={cn(
      'flex h-10 w-full rounded-lg border border-[#E5E7EB] bg-white px-3 py-2 text-sm text-[#171717] placeholder:text-[#A3A3A3] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F57C00]/30 focus-visible:border-[#F57C00] disabled:cursor-not-allowed disabled:bg-[#F8FAFC] disabled:text-[#737373]',
      className
    )}
    {...props}
  />
));
Input.displayName = 'Input';

export const Select = React.forwardRef<
  HTMLSelectElement,
  React.SelectHTMLAttributes<HTMLSelectElement>
>(({ className, children, ...props }, ref) => (
  <select
    ref={ref}
    className={cn(
      'flex h-10 w-full rounded-lg border border-[#E5E7EB] bg-white px-3 py-2 text-sm text-[#171717] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F57C00]/30 focus-visible:border-[#F57C00] disabled:cursor-not-allowed disabled:bg-[#F8FAFC]',
      className
    )}
    {...props}
  >
    {children}
  </select>
));
Select.displayName = 'Select';

export function Label({
  htmlFor,
  className,
  children,
}: {
  htmlFor?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <label
      htmlFor={htmlFor}
      className={cn('block text-xs font-medium text-[#525252] mb-1.5', className)}
    >
      {children}
    </label>
  );
}

export function DialogModal({
  open,
  onClose,
  title,
  description,
  maxWidthClass = 'max-w-2xl',
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  maxWidthClass?: string;
  children: React.ReactNode;
}) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-title"
    >
      <div
        className={cn(
          'w-full bg-white rounded-xl border border-[#E5E7EB] shadow-xl overflow-hidden my-auto',
          maxWidthClass
        )}
      >
        <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-[#E5E7EB]">
          <div>
            <h2 id="modal-title" className="text-base font-semibold text-[#171717]">
              {title}
            </h2>
            {description && <p className="text-xs text-[#737373] mt-0.5">{description}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={`Close ${title}`}
            className="h-8 w-8 rounded-lg text-[#737373] hover:text-[#171717] hover:bg-[#F1F5F9] flex items-center justify-center text-lg leading-none cursor-pointer"
          >
            ×
          </button>
        </div>
        <div className="px-6 py-5 max-h-[80vh] overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}

export function SegmentedTabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: Array<{ id: T; label: string; count?: number }>;
  value: T;
  onChange: (val: T) => void;
}) {
  return (
    <div
      role="tablist"
      className="inline-flex items-center gap-1 p-1 bg-[#F1F5F9] rounded-lg border border-[#E5E7EB] overflow-x-auto max-w-full"
    >
      {tabs.map((tab) => {
        const active = value === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(tab.id)}
            className={cn(
              'px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer',
              active
                ? 'bg-white text-[#171717] shadow-xs'
                : 'text-[#64748B] hover:text-[#171717]'
            )}
          >
            {tab.label}
            {tab.count !== undefined && (
              <span className="ml-1.5 text-[11px] font-mono text-[#737373]">({tab.count})</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
