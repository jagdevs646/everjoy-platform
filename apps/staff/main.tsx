import { mount } from '../../packages/web/shell';
import { InternalLogin } from '../../packages/web/internal-login';
import { StaffApp } from './portal';
import './rush.css';

const other = import.meta.env.VITE_ADMIN_URL || (import.meta.env.DEV ? 'http://localhost:5175' : '');
mount({
  site:'staff',
  Login: props => <InternalLogin portal="staff" {...props} />,
  Dashboard: props => <StaffApp {...props} onAdmin={other && props.user.role === 'ADMIN' ? () => window.location.assign(other) : undefined} />,
});
