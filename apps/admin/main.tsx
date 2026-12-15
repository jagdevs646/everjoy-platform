import { mount } from '../../packages/web/shell';
import { InternalLogin } from '../../packages/web/internal-login';
import { AdminApp } from './portal';

const other = import.meta.env.VITE_STAFF_URL || (import.meta.env.DEV ? 'http://localhost:5174' : '');
mount({
  site:'admin',
  Login: props => <InternalLogin portal="admin" {...props} />,
  Dashboard: props => <AdminApp {...props} onCounter={other && props.user.role === 'ADMIN' ? () => window.location.assign(other) : undefined} />,
});
