import { createContext, useContext } from 'react';
import type { User } from './api';

// The API is authoritative. This mirrors its grants to keep inaccessible screens out of the UI.
const EmployeeContext = createContext<User['employee']>(undefined);
export const EmployeeProvider = EmployeeContext.Provider;
export function useEmployee() {
  const employee = useContext(EmployeeContext);
  const all = employee?.role_name === 'SUPER_ADMIN';
  const driver = employee?.role_name === 'DELIVERY_STAFF';
  const can = (...permissions: string[]) => !!employee && employee.status === 'ACTIVE' &&
    (all || permissions.every(permission => employee.permissions.includes(permission)));
  return { employee, all, driver, can };
}

export const businessLabel = (kind: 'RETAIL'|'CAMPUS') => kind === 'RETAIL' ? 'Retail B2C' : 'Campus B2B2C';
export const retailLabel = (account: 'CUSTOMER'|'GUEST') =>
  account === 'CUSTOMER' ? 'Registered (App Users)' : 'Unregistered (Walk-In Customers)';
