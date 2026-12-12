import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import './Auth.css';

export default function Suspended() {
  const { logout } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const expired = params.get('reason') === 'expired';

  async function handleLogout() {
    await logout();
    navigate('/login');
  }

  return (
    <div className="suspend-shell">
      <div className="suspend-card">
        <div className="suspend-icon"><i className={`fa-solid ${expired ? 'fa-clock' : 'fa-triangle-exclamation'}`} /></div>
        <h1>{expired ? 'Your Demo License Has Expired' : 'Your License Has Been Suspended'}</h1>
        <p>
          {expired
            ? 'Your demo license has expired. Email us at support@scanr.me to get full access.'
            : 'Your access to this application has been suspended. Please contact support to resolve this issue and restore your access.'}
        </p>
        <a className="btn btn-primary btn-block" href="mailto:support@scanr.me?subject=License%20Support">
          <i className="fa-solid fa-envelope" /> Contact Support via Email
        </a>
        <button className="btn btn-secondary btn-block" style={{ marginTop: 'var(--space-3)' }} onClick={handleLogout}>
          Sign Out
        </button>
      </div>
    </div>
  );
}
