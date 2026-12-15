import React, { useMemo, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  ReceiptText,
  Package,
  ShoppingCart,
  Users,
  Wallet,
  BarChart3,
  Settings,
  Bell,
  ChevronLeft,
  ChevronRight,
  LogOut,
  Menu,
  X,
  Zap,
  Building2,
  ShieldCheck,
  CreditCard,
  ArrowLeft,
} from 'lucide-react';
import { useErp } from '../../contexts/ErpContext';
import { erpClient } from '../../services/database/client';
import { ROLE_LABELS } from '../../constants';
import { PWAInstallButton } from '../ui/PWAControls';
import type { ModuleKey } from '../../types';
import { cn, formatDateTimeIN } from '../../utils/format';

interface NavItem {
  key: ModuleKey;
  label: string;
  to: string;
  icon: React.ComponentType<{ className?: string }>;
}

const NAV_ITEMS: NavItem[] = [
  { key: 'dashboard', label: 'Dashboard', to: '/dashboard', icon: LayoutDashboard },
  { key: 'billing', label: 'Billing', to: '/billing', icon: ReceiptText },
  { key: 'stock', label: 'Stock', to: '/stock', icon: Package },
  { key: 'purchases', label: 'Purchases', to: '/purchases', icon: ShoppingCart },
  { key: 'parties', label: 'Parties', to: '/parties', icon: Users },
  { key: 'money', label: 'Money', to: '/money', icon: Wallet },
  { key: 'reports', label: 'Reports', to: '/reports', icon: BarChart3 },
  { key: 'settings', label: 'Settings', to: '/settings', icon: Settings },
];

export function AppShell() {
  const {
    user,
    state,
    logout,
    impersonatingFromAdmin,
    returnToAdmin,
    hasPermission,
    setStateDirectly,
  } = useErp();
  const location = useLocation();
  const navigate = useNavigate();

  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  const visibleNav = useMemo(
    () => NAV_ITEMS.filter((item) => hasPermission(item.key)),
    [hasPermission]
  );

  const currentNav = useMemo(() => {
    const found = NAV_ITEMS.find((n) => location.pathname.startsWith(n.to));
    return found ? found.label : 'Dashboard';
  }, [location.pathname]);

  const notifications = useMemo(() => {
    if (!state) return [];
    return Object.values(state.notifications).sort((a, b) => b.createdAt - a.createdAt);
  }, [state]);

  const unreadCount = useMemo(
    () => notifications.filter((n) => !n.read).length,
    [notifications]
  );

  const primaryBranch = useMemo(() => {
    if (!state) return null;
    return Object.values(state.branches).find((b) => b.isPrimary) || Object.values(state.branches)[0];
  }, [state]);

  const handleMarkAllRead = async () => {
    try {
      const res = (await erpClient.markNotificationsRead()) as { state?: typeof state };
      if (res.state) setStateDirectly(res.state);
    } catch {
      // ignore
    }
  };

  const initials = (user?.name || 'VE')
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="min-h-screen flex bg-[#F8FAFC] text-[#171717]">
      {/* Desktop Collapsible Sidebar */}
      <aside
        className={cn(
          'hidden lg:flex flex-col sticky top-0 h-screen overflow-y-auto bg-white border-r border-[#E5E7EB] shrink-0 transition-[width] duration-150 no-print',
          collapsed ? 'w-[76px]' : 'w-[248px]'
        )}
      >
        <div className="h-16 px-4 flex items-center justify-between border-b border-[#E5E7EB]">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-9 w-9 rounded-lg bg-[#F57C00] text-white flex items-center justify-center shrink-0">
              <Zap className="h-5 w-5" />
            </div>
            {!collapsed && (
              <span className="font-display font-bold text-[15px] tracking-tight text-[#171717] truncate">
                {state?.profile.businessName || 'VoltEdge EV'}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="h-7 w-7 rounded-md text-[#737373] hover:text-[#171717] hover:bg-[#F1F5F9] flex items-center justify-center cursor-pointer shrink-0"
          >
            {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
          </button>
        </div>

        <nav aria-label="Main navigation" className="flex-1 p-3 space-y-1 overflow-y-auto">
          {visibleNav.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.key}
                to={item.to}
                title={collapsed ? item.label : undefined}
                className={({ isActive }) =>
                  cn(
                    'flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap',
                    isActive
                      ? 'bg-[#FFF7ED] text-[#C2410C]'
                      : 'text-[#525252] hover:bg-[#F8FAFC] hover:text-[#171717]'
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    <Icon
                      className={cn(
                        'h-[18px] w-[18px] shrink-0',
                        isActive ? 'text-[#F57C00]' : 'text-[#737373]'
                      )}
                    />
                    {!collapsed && <span className="truncate">{item.label}</span>}
                  </>
                )}
              </NavLink>
            );
          })}
        </nav>

        <div className="p-3 border-t border-[#E5E7EB] space-y-1">
          {!collapsed && user && (
            <div className="px-2 py-2 mb-1">
              <p className="text-xs font-semibold text-[#171717] truncate">{user.name}</p>
              <p className="text-[11px] text-[#737373] truncate">{ROLE_LABELS[user.role]}</p>
            </div>
          )}
          {user?.subscription && (
            <button
              type="button"
              onClick={() => navigate('/settings?tab=subscription')}
              title={collapsed ? 'My Plan & Billing' : undefined}
              className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium text-[#525252] hover:bg-[#FFF7ED] hover:text-[#C2410C] transition-colors cursor-pointer"
            >
              <CreditCard className="h-4 w-4 shrink-0 text-[#F57C00]" />
              {!collapsed && <span className="truncate">My Plan &amp; Billing</span>}
            </button>
          )}
          {user?.isPlatformAdmin && (
            <button
              type="button"
              onClick={() => navigate('/admin')}
              title={collapsed ? 'Admin Provisioning' : undefined}
              className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium text-[#525252] hover:bg-[#FFF7ED] hover:text-[#C2410C] transition-colors cursor-pointer"
            >
              <ShieldCheck className="h-4 w-4 shrink-0 text-[#F57C00]" />
              {!collapsed && <span className="truncate">Admin Portal</span>}
            </button>
          )}
          <button
            type="button"
            onClick={() => logout().then(() => navigate('/login'))}
            className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium text-[#525252] hover:bg-[#FEF2F2] hover:text-[#DC2626] transition-colors cursor-pointer"
          >
            <LogOut className="h-4 w-4 shrink-0" />
            {!collapsed && <span>Sign Out</span>}
          </button>
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex no-print">
          <div
            className="fixed inset-0 bg-black/40"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-[264px] max-w-[85vw] bg-white h-full flex flex-col border-r border-[#E5E7EB]">
            <div className="h-16 px-4 flex items-center justify-between border-b border-[#E5E7EB]">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="h-8 w-8 rounded-lg bg-[#F57C00] text-white flex items-center justify-center shrink-0">
                  <Zap className="h-4 w-4" />
                </div>
                <span className="font-display font-bold text-sm text-[#171717] truncate">
                  {state?.profile.businessName || 'VoltEdge EV'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setMobileOpen(false)}
                aria-label="Close navigation menu"
                className="h-9 w-9 rounded-lg flex items-center justify-center text-[#525252] hover:bg-[#F1F5F9]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav aria-label="Mobile navigation" className="flex-1 p-3 space-y-1 overflow-y-auto">
              {visibleNav.map((item) => {
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.key}
                    to={item.to}
                    onClick={() => setMobileOpen(false)}
                    className={({ isActive }) =>
                      cn(
                        'flex items-center gap-3 px-3 py-3 rounded-lg text-sm font-medium transition-colors',
                        isActive
                          ? 'bg-[#FFF7ED] text-[#C2410C]'
                          : 'text-[#525252] hover:bg-[#F8FAFC] hover:text-[#171717]'
                      )
                    }
                  >
                    <Icon className="h-5 w-5 shrink-0" />
                    <span>{item.label}</span>
                  </NavLink>
                );
              })}
            </nav>
            <div className="p-3 border-t border-[#E5E7EB] space-y-1">
              {user?.subscription && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileOpen(false);
                    navigate('/settings?tab=subscription');
                  }}
                  className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-[#171717] hover:bg-[#FFF7ED] hover:text-[#C2410C]"
                >
                  <CreditCard className="h-4 w-4 text-[#F57C00]" />
                  <span>My Plan &amp; Billing</span>
                </button>
              )}
              {user?.isPlatformAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileOpen(false);
                    navigate('/admin');
                  }}
                  className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-[#171717] hover:bg-[#FFF7ED] hover:text-[#C2410C]"
                >
                  <ShieldCheck className="h-4 w-4 text-[#F57C00]" />
                  <span>Admin Portal</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setMobileOpen(false);
                  logout().then(() => navigate('/login'));
                }}
                className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-[#DC2626] hover:bg-[#FEF2F2]"
              >
                <LogOut className="h-4 w-4" />
                <span>Sign Out</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {impersonatingFromAdmin && user && (
          <div className="bg-[#171717] text-white px-4 lg:px-8 py-2 flex flex-wrap items-center justify-between gap-2 text-xs no-print">
            <div className="flex items-center gap-2 min-w-0">
              <ShieldCheck className="h-4 w-4 text-[#F57C00] shrink-0" />
              <span className="truncate">
                Admin Customer View: <strong>{user.subscription?.dealershipName || user.name}</strong> ({user.email})
              </span>
            </div>
            <button
              type="button"
              onClick={() => returnToAdmin().then(() => navigate('/admin'))}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-[#F57C00] hover:bg-[#EA580C] text-white font-semibold cursor-pointer shrink-0"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Return to Admin Console</span>
            </button>
          </div>
        )}
        {/* Top Bar */}
        <header className="h-16 bg-white border-b border-[#E5E7EB] px-4 lg:px-8 flex items-center justify-between gap-4 sticky top-0 z-30 no-print">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden h-10 w-10 rounded-lg border border-[#E5E7EB] flex items-center justify-center text-[#171717] hover:bg-[#F8FAFC] shrink-0"
            >
              <Menu className="h-5 w-5" />
            </button>
            <h1 className="font-display text-lg font-semibold text-[#171717] truncate">
              {currentNav}
            </h1>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <PWAInstallButton compact />
            {primaryBranch && (
              <div className="hidden sm:flex items-center gap-1.5 text-xs text-[#737373] whitespace-nowrap">
                <Building2 className="h-3.5 w-3.5 text-[#737373]" />
                <span>{primaryBranch.branchName}</span>
              </div>
            )}

            {/* Notifications Button */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setNotifOpen((o) => !o);
                  setProfileOpen(false);
                }}
                aria-label="Open notifications"
                className="relative h-10 w-10 rounded-lg border border-[#E5E7EB] bg-white hover:bg-[#F8FAFC] flex items-center justify-center text-[#525252] cursor-pointer"
              >
                <Bell className="h-4 w-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 h-4 min-w-4 px-1 rounded-full bg-[#F57C00] text-white text-[10px] font-mono font-semibold flex items-center justify-center">
                    {unreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div className="absolute right-0 mt-2 w-80 bg-white rounded-xl border border-[#E5E7EB] shadow-lg z-40 overflow-hidden">
                  <div className="px-4 py-3 border-b border-[#E5E7EB] flex items-center justify-between">
                    <span className="text-xs font-semibold text-[#171717]">Notifications</span>
                    {unreadCount > 0 && (
                      <button
                        type="button"
                        onClick={handleMarkAllRead}
                        className="text-xs font-medium text-[#F57C00] hover:underline cursor-pointer"
                      >
                        Mark all read
                      </button>
                    )}
                  </div>
                  <div className="max-h-72 overflow-y-auto divide-y divide-[#F1F5F9]">
                    {notifications.length === 0 ? (
                      <p className="px-4 py-6 text-xs text-[#737373] text-center">
                        No alerts right now.
                      </p>
                    ) : (
                      notifications.slice(0, 8).map((n) => (
                        <div key={n.id} className={cn('px-4 py-3', !n.read && 'bg-[#FFF7ED]/50')}>
                          <p className="text-xs font-semibold text-[#171717]">{n.title}</p>
                          <p className="text-xs text-[#525252] mt-0.5">{n.message}</p>
                          <p className="text-[11px] text-[#737373] mt-1 font-mono">
                            {formatDateTimeIN(n.createdAt)}
                          </p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Profile Dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setProfileOpen((o) => !o);
                  setNotifOpen(false);
                }}
                aria-label="Account menu"
                className="flex items-center gap-2.5 h-10 px-1.5 md:pl-1.5 md:pr-3 rounded-lg border border-[#E5E7EB] bg-white hover:bg-[#F8FAFC] cursor-pointer"
              >
                <span className="h-7 w-7 rounded-md bg-[#171717] text-white text-xs font-semibold flex items-center justify-center">
                  {initials}
                </span>
                <span className="hidden md:block text-xs font-medium text-[#171717] whitespace-nowrap">
                  {user?.name}
                </span>
              </button>

              {profileOpen && user && (
                <div className="absolute right-0 mt-2 w-60 bg-white rounded-xl border border-[#E5E7EB] shadow-lg z-40 py-2">
                  <div className="px-4 py-2 border-b border-[#F1F5F9]">
                    <p className="text-sm font-semibold text-[#171717] truncate">{user.name}</p>
                    <p className="text-xs text-[#737373] truncate">{user.email}</p>
                    <p className="text-xs font-medium text-[#F57C00] mt-0.5">
                      {ROLE_LABELS[user.role]}
                    </p>
                  </div>
                  {user.subscription && (
                    <button
                      type="button"
                      onClick={() => {
                        setProfileOpen(false);
                        navigate('/settings?tab=subscription');
                      }}
                      className="w-full text-left px-4 py-2 text-xs text-[#171717] hover:bg-[#F8FAFC] cursor-pointer"
                    >
                      My Subscription &amp; Plans
                    </button>
                  )}
                  {user.isPlatformAdmin && (
                    <button
                      type="button"
                      onClick={() => {
                        setProfileOpen(false);
                        navigate('/admin');
                      }}
                      className="w-full text-left px-4 py-2 text-xs text-[#171717] hover:bg-[#F8FAFC] cursor-pointer"
                    >
                      Admin Account Provisioning
                    </button>
                  )}
                  {hasPermission('settings') && (
                    <button
                      type="button"
                      onClick={() => {
                        setProfileOpen(false);
                        navigate('/settings');
                      }}
                      className="w-full text-left px-4 py-2 text-xs text-[#171717] hover:bg-[#F8FAFC] cursor-pointer"
                    >
                      Business & Role Settings
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setProfileOpen(false);
                      logout().then(() => navigate('/login'));
                    }}
                    className="w-full text-left px-4 py-2 text-xs text-[#DC2626] hover:bg-[#FEF2F2] cursor-pointer"
                  >
                    Sign Out
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 p-4 lg:p-8 max-w-[1440px] w-full mx-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
