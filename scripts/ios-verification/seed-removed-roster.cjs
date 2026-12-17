const base = 'http://127.0.0.1:3344/api';
const headers = { 'content-type': 'application/json', 'x-ej': '1', 'x-ej-client': 'app' };

async function api(path, body, { method = body ? 'POST' : 'GET', auth = true, extra = {} } = {}) {
  const requestHeaders = { ...headers, ...extra };
  if (!auth) delete requestHeaders.authorization;
  const response = await fetch(base + path, { headers: requestHeaders, method, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(path + ' returned ' + response.status + ': ' + await response.text());
  return response.json();
}

async function seed() {
  const password = process.env.ADMIN_PASSWORD;
  if (!password) throw new Error('Set ADMIN_PASSWORD for the verification account');
  const { token } = await api('/auth/login', { loginId: 'ADMIN', password });
  headers.authorization = 'Bearer ' + token;
  const { hostels } = await api('/public/info');
  for (const [idCardNo, name] of [['QAROSTER1', 'QA Roster One'], ['QAROSTER2', 'QA Roster Two']])
    await api('/admin/students', { idCardNo, name, hostelId: hostels[0].id, roomNo: 'QA1' });
  const { rows } = await api('/ops/students?q=QAROSTER');
  const { changed } = await api('/admin/students/leave', { ids: rows.map(row => row.id) });
  if (changed !== 2) throw new Error('Expected two removed demo students');
  await api('/admin/students', { idCardNo: 'QACODES', name: 'QA Access Codes', hostelId: hostels[0].id, roomNo: 'QA2' });
  await api('/admin/settings', { monthly_order_limit: 2 }, { method: 'PUT' });
  const { rows: places } = await api('/access/workspaces');
  const campus = places.find(place => place.kind === 'CAMPUS');
  const retail = places.find(place => place.kind === 'RETAIL');
  if (!campus || !retail) throw new Error('Expected both campus and retail fixtures');
  const { rows: staff } = await api('/admin/staff');
  const enrolmentStaff = staff.find(person => person.login_id === 'STAFF2');
  if (!enrolmentStaff) throw new Error('Expected STAFF2 for the enrollment grant');
  await api('/admin/staff/' + enrolmentStaff.id + '/access', { workspaces: [campus.id], enrolment: [campus.id] }, { method: 'PUT' });
  const retailScope = { 'x-ej-workspace': String(retail.id) };
  await api('/admin/settings', { student_email_otp: false }, { method: 'PUT', extra: retailScope });
  await api('/auth/customer-signup', {
    name: 'QA Search Customer', mobile: '9881200456', email: 'qa-search@example.test',
    address: 'Sample Road, Test City', password: 'QATest#456',
  }, { auth: false, extra: { ...retailScope, 'x-ej-customer': '1' } });
}

seed().catch(error => { console.error(error); process.exitCode = 1; });
