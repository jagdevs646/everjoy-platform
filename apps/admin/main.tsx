import { mount } from '../../packages/web/shell';
import { InternalLogin } from '../../packages/web/internal-login';
import { AdminApp } from './portal';

import {OpsMark, OfficeIntro} from './ops-shell';
import './ops.css';

const other = import.meta.env.VITE_STAFF_URL || (import.meta.env.DEV ? 'http://localhost:5174' : '');
mount({
  site:'admin',
  Login: props => <InternalLogin portal="admin" mark={<OpsMark/>} intro={<OfficeIntro/>} {...props} />,
  Dashboard: props => <AdminApp {...props} onCounter={other && props.user.role === 'ADMIN' ? () => window.location.assign(other) : undefined} />,
});
