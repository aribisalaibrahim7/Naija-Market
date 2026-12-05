import React, { useState } from 'react';
import { ArrowLeft, Menu, X } from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';

export interface ConsoleNavItem {
  id: string;
  label: string;
  icon: React.ReactNode;
  count?: number;
}

interface ConsoleShellProps {
  title: string;
  subtitle: string;
  items: ConsoleNavItem[];
  activeId: string;
  onSelect: (id: string) => void;
  headerAction?: React.ReactNode;
  sidebarExtra?: React.ReactNode;
  children: React.ReactNode;
}

export const ConsoleShell: React.FC<ConsoleShellProps> = ({
  title,
  subtitle,
  items,
  activeId,
  onSelect,
  headerAction,
  sidebarExtra,
  children,
}) => {
  const { navigate, profile, signOut } = useApp();
  const [drawerOpen, setDrawerOpen] = useState(false);

  const activeItem = items.find((i) => i.id === activeId);

  const navBody = (
    <div className="flex flex-col h-full bg-[#F2F0EB] border-r border-[#E4E0D8]">
      <div className="px-5 py-5 border-b border-[#E4E0D8]">
        <button
          type="button"
          onClick={() => navigate('/')}
          className="inline-flex items-center gap-1.5 text-xs text-[#57534E] hover:text-[#0B4F3A] mb-3 cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to storefront
        </button>
        <h1 className="font-serif text-lg font-medium text-[#171614] leading-tight">{title}</h1>
        <p className="text-xs text-[#57534E] mt-0.5 truncate">{subtitle}</p>
      </div>

      {sidebarExtra && <div className="px-4 py-3 border-b border-[#E4E0D8]">{sidebarExtra}</div>}

      <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-0.5" aria-label={title}>
        {items.map((item) => {
          const active = item.id === activeId;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelect(item.id);
                setDrawerOpen(false);
              }}
              className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-sm transition-colors cursor-pointer ${
                active
                  ? 'bg-[#0B4F3A] text-white font-medium'
                  : 'text-[#3F3D39] hover:bg-[#E8E4DC] hover:text-[#171614]'
              }`}
            >
              <span className="inline-flex items-center gap-2.5 truncate">
                <span className="shrink-0 opacity-85">{item.icon}</span>
                <span className="truncate">{item.label}</span>
              </span>
              {typeof item.count === 'number' && item.count > 0 && (
                <span
                  className={`font-mono text-[11px] tabular-nums shrink-0 ${
                    active ? 'text-white/85' : 'text-[#57534E]'
                  }`}
                >
                  {item.count}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {profile && (
        <div className="px-5 py-4 border-t border-[#E4E0D8] text-xs">
          <p className="font-medium text-[#171614] truncate">{profile.displayName}</p>
          <p className="text-[#57534E] truncate">{profile.email}</p>
          <button
            type="button"
            onClick={signOut}
            className="mt-2 text-[#57534E] hover:text-[#171614] underline underline-offset-4 cursor-pointer"
          >
            Sign out
          </button>
        </div>
      )}
    </div>
  );

  return (
    <div className="min-h-screen bg-[#FAF9F6] text-[#171614] flex">
      {/* Desktop persistent left sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 sticky top-0 h-screen">{navBody}</aside>

      {/* Mobile slide-over drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-[#171614]/35" onClick={() => setDrawerOpen(false)} />
          <div className="relative z-10 w-64 h-full">
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              aria-label="Close sidebar"
              className="absolute top-3 right-3 p-1.5 text-[#57534E] hover:text-[#171614] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
            {navBody}
          </div>
        </div>
      )}

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 h-14 bg-[#FAF9F6]/95 backdrop-blur-sm border-b border-[#E4E0D8] px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open menu"
              className="lg:hidden h-9 w-9 flex items-center justify-center border border-[#D6D1C7] text-[#171614] cursor-pointer shrink-0"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <p className="text-xs text-[#78716C] truncate">
                {title} / <span className="text-[#171614] font-medium">{activeItem?.label}</span>
              </p>
            </div>
          </div>
          {headerAction && <div className="flex items-center gap-2 shrink-0">{headerAction}</div>}
        </header>

        <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8">{children}</main>
      </div>
    </div>
  );
};
