import { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { ConfirmProvider } from './components/ConfirmDialog';
import ProtectedRoute from './components/ProtectedRoute';
// v5 "Aurora Glass" skin — imported after every page stylesheet so the whole
// product keeps the design-v5 look in dev and in the production bundle.
import './v5.css';

// Every page is loaded on demand, in its own chunk. Before this, one static
// import graph pulled every page (charting libraries, strategy builder,
// backtester, admin…) into the initial bundle, which slowed the first paint of
// every route — the dashboard especially. React.lazy keeps the first load to
// the shell + the page actually being opened; visited pages are cached by the
// browser, and later routes load in parallel.
const Login = lazy(() => import('./pages/Login'));
const Register = lazy(() => import('./pages/Register'));
const AuthRecovery = lazy(() => import('./pages/AuthRecovery'));
const Dashboard = lazy(() => import('./pages/Dashboard'));
const ChallengeList = lazy(() => import('./pages/ChallengeList'));
const ChallengeSummary = lazy(() => import('./pages/ChallengeSummary'));
const ChallengeDetail = lazy(() => import('./pages/ChallengeDetail'));
const LicenseActivate = lazy(() => import('./pages/LicenseActivate'));
const Suspended = lazy(() => import('./pages/Suspended'));
const Terms = lazy(() => import('./pages/Terms'));
const Privacy = lazy(() => import('./pages/Privacy'));
const Refund = lazy(() => import('./pages/Refund'));
const Features = lazy(() => import('./pages/Features'));
const Pricing = lazy(() => import('./pages/Pricing'));
const SetupGuide = lazy(() => import('./pages/SetupGuide'));
const Home = lazy(() => import('./pages/Home'));
const Admin = lazy(() => import('./pages/admin/Admin'));
const Settings = lazy(() => import('./pages/settings/Settings'));
const Strategy = lazy(() => import('./pages/Strategy'));
const IndicatorBuilder = lazy(() => import('./pages/IndicatorBuilder'));
const EconomicCalendar = lazy(() => import('./pages/EconomicCalendar'));
const Strategies = lazy(() => import('./pages/Strategies'));
const BotsHub = lazy(() => import('./pages/BotsHub'));
const Bots = lazy(() => import('./pages/Bots'));
const Journal = lazy(() => import('./pages/Journal'));
const Notifications = lazy(() => import('./pages/Notifications'));
const StrategyAI = lazy(() => import('./pages/StrategyAI'));
const Backtest = lazy(() => import('./pages/Backtest'));
const Terminal = lazy(() => import('./pages/Terminal'));
const CoinDetail = lazy(() => import('./pages/CoinDetail'));
const Scanner = lazy(() => import('./pages/Scanner'));
const Referrals = lazy(() => import('./pages/Referrals'));
const Chat = lazy(() => import('./pages/Chat'));
const Affiliates = lazy(() => import('./pages/Affiliates'));
const AffiliateDashboard = lazy(() => import('./pages/AffiliateDashboard'));

function RouteFallback() {
  return (
    <div className="app-route-fallback" role="status" aria-label="Loading page">
      <i aria-hidden="true" />
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <ConfirmProvider>
        <Suspense fallback={<RouteFallback />}>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/register" element={<Register />} />
          <Route path="/forgot-password" element={<AuthRecovery />} />
          <Route path="/reset-password" element={<AuthRecovery />} />
          <Route path="/verify-email" element={<AuthRecovery />} />
          <Route
            path="/dashboard"
            element={
              <ProtectedRoute>
                <Dashboard />
              </ProtectedRoute>
            }
          />
          <Route
            path="/challenge"
            element={
              <ProtectedRoute>
                <ChallengeList />
              </ProtectedRoute>
            }
          />
          <Route
            path="/challenge/:id"
            element={
              <ProtectedRoute>
                <ChallengeSummary />
              </ProtectedRoute>
            }
          />
          <Route
            path="/challenge/:id/chart"
            element={
              <ProtectedRoute>
                <ChallengeDetail />
              </ProtectedRoute>
            }
          />
          <Route
            path="/license"
            element={
              <ProtectedRoute withLayout={false}>
                <LicenseActivate />
              </ProtectedRoute>
            }
          />
          <Route
            path="/suspended"
            element={
              <ProtectedRoute withLayout={false}>
                <Suspended />
              </ProtectedRoute>
            }
          />
          <Route path="/terms" element={<Terms />} />
          <Route path="/privacy" element={<Privacy />} />
          <Route path="/refund" element={<Refund />} />
          <Route path="/features" element={<Features />} />
          <Route path="/pricing" element={<Pricing />} />
          <Route path="/setup-guide" element={<SetupGuide />} />
          <Route path="/affiliates" element={<Affiliates />} />
          <Route path="/partners" element={<Affiliates />} />
          <Route path="/affiliate/:token" element={<AffiliateDashboard />} />
          <Route path="/" element={<Home />} />
          <Route
            path="/admin"
            element={
              <ProtectedRoute withLayout={false} requireAdmin>
                <Admin />
              </ProtectedRoute>
            }
          />
          <Route
            path="/settings"
            element={
              <ProtectedRoute>
                <Settings />
              </ProtectedRoute>
            }
          />
          <Route
            path="/strategies"
            element={
              <ProtectedRoute>
                <Strategies />
              </ProtectedRoute>
            }
          />
          <Route
            path="/bots"
            element={
              <ProtectedRoute>
                <BotsHub />
              </ProtectedRoute>
            }
          />
          <Route
            path="/bots/new"
            element={
              <ProtectedRoute>
                <BotsHub />
              </ProtectedRoute>
            }
          />
          <Route
            path="/bots/new/:newKind"
            element={
              <ProtectedRoute>
                <BotsHub />
              </ProtectedRoute>
            }
          />
          <Route
            path="/bots/:kind/:id"
            element={
              <ProtectedRoute>
                <Bots />
              </ProtectedRoute>
            }
          />
          <Route
            path="/notifications"
            element={
              <ProtectedRoute>
                <Notifications />
              </ProtectedRoute>
            }
          />
          <Route
            path="/journal"
            element={
              <ProtectedRoute>
                <Journal />
              </ProtectedRoute>
            }
          />
          <Route
            path="/strategy"
            element={
              <ProtectedRoute>
                <Strategy />
              </ProtectedRoute>
            }
          />
          <Route
            path="/indicators"
            element={
              <ProtectedRoute>
                <IndicatorBuilder />
              </ProtectedRoute>
            }
          />
          <Route
            path="/indicator-builder"
            element={
              <ProtectedRoute>
                <IndicatorBuilder />
              </ProtectedRoute>
            }
          />
          <Route
            path="/economic-calendar"
            element={
              <ProtectedRoute>
                <EconomicCalendar />
              </ProtectedRoute>
            }
          />
          <Route
            path="/strategy-ai"
            element={
              <ProtectedRoute>
                <StrategyAI />
              </ProtectedRoute>
            }
          />
          <Route
            path="/copilot"
            element={
              <ProtectedRoute>
                <StrategyAI />
              </ProtectedRoute>
            }
          />
          <Route
            path="/backtest"
            element={
              <ProtectedRoute>
                <Backtest />
              </ProtectedRoute>
            }
          />
          <Route
            path="/terminal"
            element={
              <ProtectedRoute>
                <Terminal />
              </ProtectedRoute>
            }
          />
          <Route
            path="/coin-detail"
            element={
              <ProtectedRoute>
                <CoinDetail />
              </ProtectedRoute>
            }
          />
          <Route
            path="/scanner"
            element={
              <ProtectedRoute>
                <Scanner />
              </ProtectedRoute>
            }
          />
          <Route
            path="/referrals"
            element={
              <ProtectedRoute>
                <Referrals />
              </ProtectedRoute>
            }
          />
          <Route
            path="/chat"
            element={
              <ProtectedRoute>
                <Chat />
              </ProtectedRoute>
            }
          />
          {/* Everything else still lives on the Express-rendered pages during the migration. */}
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
        </Suspense>
        </ConfirmProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
