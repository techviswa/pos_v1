import React, { Suspense, lazy, useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { UiProvider } from './contexts/UiContext';
import { ActiveOutletProvider } from './core/outlets/store/ActiveOutletContext';
import { ProtectedRoute } from './components/ProtectedRoute';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import { GlobalErrorHandlers } from './components/GlobalErrorHandlers';
import { OfflineStatus } from './components/OfflineStatus';
import { Toaster } from './components/ui/sonner';
import { ModuleGate } from './core/modules/components/ModuleGate';
import { FeatureGate } from './core/platform/components/FeatureGate';
import { getDefaultRouteForUser } from './core/navigation/utils/defaultRoute';
import './App.css';
import './styles/taskoora.css';
import { PublicQrRoutes } from './components/PublicQrRoutes';
import { preloadRoutePages } from './lib/routePreload';

const lazyPage = (loader, exportName) => {
  const Component = lazy(() => loader().then((module) => ({ default: module[exportName] })));
  Component.preload = () => loader();
  return Component;
};

const Login = lazyPage(() => import('./pages/Login'), 'Login');
const ForgotPassword = lazyPage(() => import('./pages/ForgotPassword'), 'ForgotPassword');
const ResetPassword = lazyPage(() => import('./pages/ResetPassword'), 'ResetPassword');
const AcceptInvite = lazyPage(() => import('./pages/AcceptInvite'), 'AcceptInvite');
const Dashboard = lazyPage(() => import('./pages/Dashboard'), 'Dashboard');
const DashboardMetricDetail = lazyPage(() => import('./pages/DashboardMetricDetail'), 'DashboardMetricDetail');
const Manager = lazyPage(() => import('./pages/Manager'), 'Manager');
const Waiter = lazyPage(() => import('./pages/Waiter'), 'Waiter');
const Chef = lazyPage(() => import('./pages/Chef'), 'Chef');
const RoleMetricDetail = lazyPage(() => import('./pages/RoleMetricDetail'), 'RoleMetricDetail');
const RestaurantBillingPage = lazyPage(() => import('./modules/restaurant/pages/RestaurantBillingPage'), 'RestaurantBillingPage');
const Inventory = lazyPage(() => import('./pages/Inventory'), 'Inventory');
const InventorySummaryPage = lazyPage(() => import('./pages/InventorySummaryPage'), 'InventorySummaryPage');
const CentralKitchen = lazyPage(() => import('./pages/CentralKitchen'), 'CentralKitchen');
const CentralKitchenMetricDetail = lazyPage(() => import('./pages/CentralKitchenMetricDetail'), 'CentralKitchenMetricDetail');
const Reports = lazyPage(() => import('./pages/Reports'), 'Reports');
const Products = lazyPage(() => import('./pages/Products'), 'Products');
const PriceRules = lazyPage(() => import('./pages/PriceRules'), 'PriceRules');
const TimeClock = lazyPage(() => import('./pages/TimeClock'), 'TimeClock');
const Attendance = lazyPage(() => import('./pages/Attendance'), 'Attendance');
const Tips = lazyPage(() => import('./pages/Tips'), 'Tips');
const Customers = lazyPage(() => import('./pages/Customers'), 'Customers');
const GiftCards = lazyPage(() => import('./pages/GiftCards'), 'GiftCards');
const Payroll = lazyPage(() => import('./pages/Payroll'), 'Payroll');
const PayslipView = lazyPage(() => import('./pages/PayslipView'), 'PayslipView');
const Marketing = lazyPage(() => import('./pages/Marketing'), 'Marketing');
const PlanBilling = lazyPage(() => import('./pages/PlanBilling'), 'PlanBilling');
const CashDrawer = lazyPage(() => import('./pages/CashDrawer'), 'CashDrawer');
const QrManagement = lazyPage(() => import('./pages/QrManagement'), 'QrManagement');
const ReservationPlanner = lazyPage(() => import('./pages/ReservationPlanner'), 'ReservationPlanner');
const RestaurantBillsPage = lazyPage(() => import('./modules/restaurant/pages/RestaurantBillsPage'), 'RestaurantBillsPage');
const Staff = lazyPage(() => import('./pages/Staff'), 'Staff');
const StaffDetailPage = lazyPage(() => import('./pages/StaffDetailPage'), 'StaffDetailPage');
const StaffSummaryPage = lazyPage(() => import('./pages/StaffSummaryPage'), 'StaffSummaryPage');
const OutletDetailPage = lazyPage(() => import('./pages/OutletDetailPage'), 'OutletDetailPage');
const Settings = lazyPage(() => import('./pages/Settings'), 'Settings');
const FeedbackForm = lazyPage(() => import('./pages/FeedbackForm'), 'FeedbackForm');
const ProfileSetup = lazyPage(() => import('./pages/ProfileSetup'), 'ProfileSetup');
const KiranaPlaceholderPage = lazyPage(() => import('./modules/kirana/pages/KiranaPlaceholderPage'), 'KiranaPlaceholderPage');
const BakeryPlaceholderPage = lazyPage(() => import('./modules/bakery/pages/BakeryPlaceholderPage'), 'BakeryPlaceholderPage');

const preloadedRoutePages = [
  Dashboard,
  Manager,
  Waiter,
  Chef,
  RestaurantBillingPage,
  RestaurantBillsPage,
  Inventory,
  Reports,
  Products,
  QrManagement,
  ReservationPlanner,
  Staff,
  Settings,
  CentralKitchen,
];

const AppShellLoader = ({ label = 'Loading...' }) => (
  <div className="min-h-screen flex items-center justify-center bg-white">
    <div className="text-center">
      <div className="w-16 h-16 border-4 border-[#F59E0B] border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
      <p className="text-[#475467] font-medium">{label}</p>
    </div>
  </div>
);

const RestaurantModuleRoute = ({ children }) => (
  <ModuleGate fallbackPath="/settings" moduleKey="restaurant">
    {children}
  </ModuleGate>
);

const RestaurantFeatureRoute = ({ featureKey, children }) => (
  <RestaurantModuleRoute>
    <FeatureGate fallbackPath="/settings" featureKey={featureKey}>
      {children}
    </FeatureGate>
  </RestaurantModuleRoute>
);

const AppRoutes = () => {
  const { user, loading } = useAuth();
  const defaultPath = getDefaultRouteForUser(user);

  useEffect(() => {
    if (!user) {
      return undefined;
    }

    const preload = () => {
      void preloadRoutePages(preloadedRoutePages);
    };

    if ("requestIdleCallback" in window) {
      const idleId = window.requestIdleCallback(preload, { timeout: 2500 });
      return () => window.cancelIdleCallback?.(idleId);
    }

    const timer = window.setTimeout(preload, 800);
    return () => window.clearTimeout(timer);
  }, [user]);

  if (loading) {
    return <AppShellLoader />;
  }

  return (
    <Suspense fallback={<AppShellLoader />}>
      <Routes>
        <Route path="/cash-drawer" element={<ProtectedRoute requirePermission="billing" requireRoles={['Owner', 'Manager', 'Cashier']}><RestaurantFeatureRoute featureKey="billing"><CashDrawer /></RestaurantFeatureRoute></ProtectedRoute>} />
        <Route path="/feedback/:token" element={<FeedbackForm />} />
        <Route path="/login" element={<Login />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/invite/:token" element={<AcceptInvite />} />
        <Route
          path="/complete-profile"
          element={
            <ProtectedRoute allowIncompleteProfile>
              <ProfileSetup />
            </ProtectedRoute>
          }
        />
        <Route
          path="/dashboard"
          element={
            <ProtectedRoute requirePermission="dashboard">
              <RestaurantFeatureRoute featureKey="reports">
                <Dashboard />
              </RestaurantFeatureRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/dashboard/:metric"
          element={
            <ProtectedRoute requirePermission="dashboard">
              <RestaurantFeatureRoute featureKey="reports">
                <DashboardMetricDetail />
              </RestaurantFeatureRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/manager"
          element={
            <ProtectedRoute requirePermission="manager_view">
              <RestaurantFeatureRoute featureKey="reports">
                <Manager />
              </RestaurantFeatureRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/manager/:metric"
          element={
            <ProtectedRoute requirePermission="manager_view">
              <RestaurantFeatureRoute featureKey="reports">
                <RoleMetricDetail />
              </RestaurantFeatureRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/waiter"
          element={
            <ProtectedRoute requirePermission="waiter_view">
              <RestaurantFeatureRoute featureKey="tables">
                <Waiter />
              </RestaurantFeatureRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/waiter/:metric"
          element={
            <ProtectedRoute requirePermission="waiter_view">
              <RestaurantFeatureRoute featureKey="tables">
                <RoleMetricDetail />
              </RestaurantFeatureRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/chef"
          element={
            <ProtectedRoute requirePermission="kitchen_view">
              <RestaurantFeatureRoute featureKey="kot">
                <Chef />
              </RestaurantFeatureRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/chef/:metric"
          element={
            <ProtectedRoute requirePermission="kitchen_view">
              <RestaurantFeatureRoute featureKey="kot">
                <RoleMetricDetail />
              </RestaurantFeatureRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/billing"
          element={
            <ProtectedRoute requirePermission="billing">
              <RestaurantBillingPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/qr-management"
          element={
            <ProtectedRoute requirePermission="qr_management">
              <RestaurantFeatureRoute featureKey="tables">
                <QrManagement />
              </RestaurantFeatureRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/reservations"
          element={
            <ProtectedRoute requirePermission="reservations">
              <RestaurantFeatureRoute featureKey="tables">
                <ReservationPlanner />
              </RestaurantFeatureRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/central-kitchen"
          element={
            <ProtectedRoute requirePermission="central_kitchen">
              <RestaurantFeatureRoute featureKey="inventory">
                <CentralKitchen />
              </RestaurantFeatureRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/central-kitchen/:metric"
          element={
            <ProtectedRoute requirePermission="central_kitchen">
              <RestaurantFeatureRoute featureKey="inventory">
                <CentralKitchenMetricDetail />
              </RestaurantFeatureRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/inventory"
          element={
            <ProtectedRoute requirePermission="inventory">
              <RestaurantFeatureRoute featureKey="inventory">
                <Inventory />
              </RestaurantFeatureRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/inventory/summary/:summary"
          element={
            <ProtectedRoute requirePermission="inventory">
              <RestaurantFeatureRoute featureKey="inventory">
                <InventorySummaryPage />
              </RestaurantFeatureRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/reports"
          element={
            <ProtectedRoute requirePermission="reports">
              <RestaurantFeatureRoute featureKey="reports">
                <Reports />
              </RestaurantFeatureRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/products"
          element={
            <ProtectedRoute requirePermission="products">
              <RestaurantFeatureRoute featureKey="products">
                <Products />
              </RestaurantFeatureRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/price-rules"
          element={
            <ProtectedRoute requirePermission="price_rules">
              <RestaurantFeatureRoute featureKey="products">
                <PriceRules />
              </RestaurantFeatureRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/bills"
          element={
            <ProtectedRoute requirePermission="bills">
              <RestaurantBillsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/settings"
          element={
            <ProtectedRoute requirePermission="settings">
              <Settings />
            </ProtectedRoute>
          }
        />
        <Route
          path="/staff"
          element={
            <ProtectedRoute requirePermission="staff">
              <RestaurantFeatureRoute featureKey="staff">
                <Staff />
              </RestaurantFeatureRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/staff/summary/:summary"
          element={
            <ProtectedRoute requirePermission="staff">
              <RestaurantFeatureRoute featureKey="staff">
                <StaffSummaryPage />
              </RestaurantFeatureRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/staff/:staffId/:section"
          element={
            <ProtectedRoute requirePermission="staff">
              <RestaurantFeatureRoute featureKey="staff">
                <StaffDetailPage />
              </RestaurantFeatureRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/time-clock"
          element={
            <ProtectedRoute>
              <TimeClock />
            </ProtectedRoute>
          }
        />
        <Route
          path="/attendance"
          element={
            <ProtectedRoute requirePermission="attendance">
              <Attendance />
            </ProtectedRoute>
          }
        />
        <Route
          path="/tips"
          element={
            <ProtectedRoute requirePermission="tips">
              <Tips />
            </ProtectedRoute>
          }
        />
        <Route
          path="/customers"
          element={
            <ProtectedRoute requirePermission="customers">
              <Customers />
            </ProtectedRoute>
          }
        />
        <Route
          path="/gift-cards"
          element={
            <ProtectedRoute requirePermission="gift_cards">
              <GiftCards />
            </ProtectedRoute>
          }
        />
        <Route
          path="/payroll"
          element={
            <ProtectedRoute requirePermission="payroll">
              <Payroll />
            </ProtectedRoute>
          }
        />
        <Route
          path="/plan"
          element={
            <ProtectedRoute requireOwner>
              <PlanBilling />
            </ProtectedRoute>
          }
        />
        <Route
          path="/marketing"
          element={
            <ProtectedRoute requirePermission="marketing">
              <Marketing />
            </ProtectedRoute>
          }
        />
        <Route
          path="/payslips/:payslipId"
          element={
            <ProtectedRoute>
              <PayslipView />
            </ProtectedRoute>
          }
        />
        <Route
          path="/outlets/:outletId"
          element={
            <ProtectedRoute requirePermission="central_kitchen">
              <RestaurantFeatureRoute featureKey="inventory">
                <OutletDetailPage />
              </RestaurantFeatureRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/modules/kirana"
          element={
            <ProtectedRoute requirePermission="settings">
              {/* Placeholder module: hidden unless the business has it switched on. */}
              <ModuleGate fallbackPath="/settings" moduleKey="kirana">
                <KiranaPlaceholderPage />
              </ModuleGate>
            </ProtectedRoute>
          }
        />
        <Route
          path="/modules/bakery"
          element={
            <ProtectedRoute requirePermission="settings">
              {/* Placeholder module: hidden unless the business has it switched on. */}
              <ModuleGate fallbackPath="/settings" moduleKey="bakery">
                <BakeryPlaceholderPage />
              </ModuleGate>
            </ProtectedRoute>
          }
        />
        <Route path="/" element={<Navigate to={defaultPath} replace />} />
      </Routes>
    </Suspense>
  );
};

function RouteErrorBoundary({ children }) {
  const location = useLocation();
  return <AppErrorBoundary resetKey={location.pathname}>{children}</AppErrorBoundary>;
}

function StaffApp() {
  return (
    <AuthProvider>
      <ActiveOutletProvider>
        <UiProvider>
          <>
            <RouteErrorBoundary>
              <AppRoutes />
            </RouteErrorBoundary>
            <GlobalErrorHandlers />
            <OfflineStatus />
            <Toaster position="top-right" />
          </>
        </UiProvider>
      </ActiveOutletProvider>
    </AuthProvider>
  );
}

function App() {
  return (
    <BrowserRouter>
      <RouteErrorBoundary>
        <PublicQrRoutes><StaffApp /></PublicQrRoutes>
      </RouteErrorBoundary>
    </BrowserRouter>
  );
}

export default App;
