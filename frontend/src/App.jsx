import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { ConfirmProvider } from './components/ConfirmDialog';
import ProtectedRoute from './components/ProtectedRoute';
import Login from './pages/Login';
import Register from './pages/Register';
import Dashboard from './pages/Dashboard';
import ChallengeList from './pages/ChallengeList';
import ChallengeDetail from './pages/ChallengeDetail';
import LicenseActivate from './pages/LicenseActivate';
import Suspended from './pages/Suspended';
import Terms from './pages/Terms';
import Privacy from './pages/Privacy';
import Refund from './pages/Refund';
import Features from './pages/Features';
import Pricing from './pages/Pricing';
import SetupGuide from './pages/SetupGuide';
import Home from './pages/Home';
import Admin from './pages/admin/Admin';
import Settings from './pages/settings/Settings';
import Strategy from './pages/Strategy';
import IndicatorBuilder from './pages/IndicatorBuilder';
import EconomicCalendar from './pages/EconomicCalendar';
import Strategies from './pages/Strategies';
import Bots from './pages/Bots';
import Journal from './pages/Journal';
import StrategyAI from './pages/StrategyAI';
import Backtest from './pages/Backtest';
import Terminal from './pages/Terminal';
import CoinDetail from './pages/CoinDetail';
import Scanner from './pages/Scanner';
// v5 "Aurora Glass" skin — imported after every page stylesheet so the whole
// product keeps the design-v5 look in dev and in the production bundle.
import './v5.css';

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <ConfirmProvider>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/register" element={<Register />} />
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
                <Bots />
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
          {/* Everything else still lives on the Express-rendered pages during the migration. */}
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
        </ConfirmProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
