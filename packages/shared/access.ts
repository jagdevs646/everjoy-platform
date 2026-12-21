// The API is authoritative. The portals use the same defaults for their role editor and navigation.
export const permissionLabels = {
  view:'View records', create:'Create records', edit:'Edit records', delete:'Delete records',
  approve:'Approve requests and overrides', orders:'Orders and processing', people:'Customers, students and issues',
  billing:'Payments and shift closes', settings:'Workspace settings and pricing', notices:'Notices',
  reports:'Reports and analytics', delivery:'Pickup and delivery', counter:'Staff portal',
};
export const roleLabels = {
  SUPER_ADMIN:'Super Admin', ADMIN:'Admin', CAMPUS_MANAGER:'Campus Manager', STORE_MANAGER:'Store Manager',
  FINANCE_STAFF:'Finance Staff', STORE_STAFF:'Store Staff', LAUNDRY_STAFF:'Laundry Staff', DELIVERY_STAFF:'Delivery Staff',
};
export type EmployeeRole = keyof typeof roleLabels;
export type Permission = keyof typeof permissionLabels;
export type EmployeeAccess = {
  role_name: EmployeeRole; permissions: string[]; status:'ACTIVE'|'SUSPENDED'|'INACTIVE'; email:string|null; custom_role_name?:string|null;
};
export function employeePortalRole(role:EmployeeRole) {
  return (['STORE_STAFF','LAUNDRY_STAFF','DELIVERY_STAFF'].includes(role) ? 'STAFF' : 'ADMIN') as 'STAFF'|'ADMIN';
}
const all = Object.keys(permissionLabels);
const manager = all.filter(k => k !== 'delete');
export const roleDefaults: Record<EmployeeRole,string[]> = {
  SUPER_ADMIN:all, ADMIN:all, CAMPUS_MANAGER:manager, STORE_MANAGER:manager,
  FINANCE_STAFF:['view','edit','orders','billing','reports'],
  STORE_STAFF:['view','create','edit','approve','orders','people','billing','delivery','counter'],
  LAUNDRY_STAFF:['view','edit','orders','counter'],
  DELIVERY_STAFF:['view','edit','delivery','counter'],
};

export type CustomRole = {
  id: number;
  name: string;
  base_role: Exclude<EmployeeRole, 'SUPER_ADMIN'>;
  permissions: Permission[];
  assigned: number;
};

export function permissionsAvailableTo(role: EmployeeRole): Permission[] {
  return role === 'DELIVERY_STAFF'
    ? ['view', 'edit', 'delivery', 'counter', 'billing']
    : Object.keys(permissionLabels) as Permission[];
}
