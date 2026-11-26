import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { useErp } from '../contexts/ErpContext';
import { AppShell } from '../components/layout/AppShell';
import { LoginPage } from '../pages/auth/LoginPage';
import { OfflineIndicator } from '../components/ui/PWAControls';
import type { ModuleKey } from '../types';

const AdminPortalPage = lazy(() =>
  import('../pages/admin/AdminPortalPage').then((m) => ({ default: m.AdminPortalPage }))
);
const DashboardPage = lazy(() =>
  import('../pages/dashboard/DashboardPage').then((m) => ({ default: m.DashboardPage }))
);
const BillingPage = lazy(() =>
  import('../pages/billing/BillingPage').then((m) => ({ default: m.BillingPage }))
);
const StockPage = lazy(() =>
  import('../pages/stock/StockPage').then((m) => ({ default: m.StockPage }))
);
const PurchasesPage = lazy(() =>
  import('../pages/purchases/PurchasesPage').then((m) => ({ default: m.PurchasesPage }))
);
const PartiesPage = lazy(() =>
  import('../pages/parties/PartiesPage').then((m) => ({ default: m.PartiesPage }))
);
const MoneyPage = lazy(() =>
  import('../pages/money/MoneyPage').then((m) => ({ default: m.MoneyPage }))
);
const ReportsPage = lazy(() =>
  import('../pages/reports/ReportsPage').then((m) => ({ default: m.ReportsPage }))
);
const SettingsPage = lazy(() =>
  import('../pages/settings/SettingsPage').then((m) => ({ default: m.SettingsPage }))
);

function RouteSkeleton() {
  return (
    <div className="space-y-4">
      <div className="h-8 w-52 rounded-lg bg-[#E5E7EB]/60 animate-pulse" />
      <div className="h-48 rounded-xl bg-white border border-[#E5E7EB] animate-pulse" />
    </div>
  );
}

function ProtectedRoute({
  moduleKey,
  children,
}: {
  moduleKey?: ModuleKey;
  children: React.ReactNode;
}) {
  const { user, hasPermission } = useErp();
  if (!user) return <Navigate to="/login" replace />;
  if (moduleKey && !hasPermission(moduleKey)) {
    return (
      <div className="bg-white rounded-xl border border-[#E5E7EB] p-8 text-center max-w-md mx-auto mt-10">
        <h2 className="font-display text-base font-semibold text-[#171717]">Access Restricted</h2>
        <p className="text-xs text-[#737373] mt-2">
          Your role does not have permission to open this module. Ask the dealership owner if you
          need access.
        </p>
      </div>
    );
  }
  return <>{children}</>;
}

export function AppRouter() {
  const { user } = useErp();

  return (
    <BrowserRouter>
      <Routes>
        <Route
          path="/login"
          element={user ? <Navigate to="/dashboard" replace /> : <LoginPage />}
        />
        <Route
          path="/admin"
          element={
            <Suspense fallback={<RouteSkeleton />}>
              <AdminPortalPage />
            </Suspense>
          }
        />

        <Route
          path="/"
          element={
            <ProtectedRoute>
              <AppShell />
            </ProtectedRoute>
          }
        >
          <Route index element={<Navigate to="/dashboard" replace />} />
          <Route
            path="dashboard"
            element={
              <ProtectedRoute moduleKey="dashboard">
                <Suspense fallback={<RouteSkeleton />}>
                  <DashboardPage />
                </Suspense>
              </ProtectedRoute>
            }
          />
          <Route
            path="billing"
            element={
              <ProtectedRoute moduleKey="billing">
                <Suspense fallback={<RouteSkeleton />}>
                  <BillingPage />
                </Suspense>
              </ProtectedRoute>
            }
          />
          <Route
            path="stock"
            element={
              <ProtectedRoute moduleKey="stock">
                <Suspense fallback={<RouteSkeleton />}>
                  <StockPage />
                </Suspense>
              </ProtectedRoute>
            }
          />
          <Route
            path="purchases"
            element={
              <ProtectedRoute moduleKey="purchases">
                <Suspense fallback={<RouteSkeleton />}>
                  <PurchasesPage />
                </Suspense>
              </ProtectedRoute>
            }
          />
          <Route
            path="parties"
            element={
              <ProtectedRoute moduleKey="parties">
                <Suspense fallback={<RouteSkeleton />}>
                  <PartiesPage />
                </Suspense>
              </ProtectedRoute>
            }
          />
          <Route
            path="money"
            element={
              <ProtectedRoute moduleKey="money">
                <Suspense fallback={<RouteSkeleton />}>
                  <MoneyPage />
                </Suspense>
              </ProtectedRoute>
            }
          />
          <Route
            path="reports"
            element={
              <ProtectedRoute moduleKey="reports">
                <Suspense fallback={<RouteSkeleton />}>
                  <ReportsPage />
                </Suspense>
              </ProtectedRoute>
            }
          />
          <Route
            path="settings"
            element={
              <ProtectedRoute moduleKey="settings">
                <Suspense fallback={<RouteSkeleton />}>
                  <SettingsPage />
                </Suspense>
              </ProtectedRoute>
            }
          />
        </Route>

        <Route path="*" element={<Navigate to={user ? '/dashboard' : '/login'} replace />} />
      </Routes>
      <OfflineIndicator />
    </BrowserRouter>
  );
}
