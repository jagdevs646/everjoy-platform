import type request from 'supertest';
import { expect } from 'vitest';
import { employeeTotp } from '../apps/api/employee-login.js';

type Browser = ReturnType<typeof request.agent>;

/** Uses the same password and MFA enrollment requests as a fresh employee browser. */
export async function signInAdmin(browser: Browser, login = 'admin@everjoy.test', password = process.env.ADMIN_PASSWORD!) {
  const start = await browser.post('/api/auth/employee/login').set('x-ej', '1').send({ portal: 'admin', login, password });
  expect(start.status, start.body.error).toBe(200);
  expect(start.body.user).toBeUndefined();
  expect(start.body.setup?.secret).toBeTruthy();
  const code = employeeTotp(start.body.setup.secret);
  return browser.post('/api/auth/employee/verify').set('x-ej', '1').send({ challenge: start.body.challenge, code }).expect(200);
}

export function signInStaff(browser: Browser, login: string, password = process.env.DEMO_PASSWORD!) {
  return browser.post('/api/auth/employee/login').set('x-ej', '1').send({ portal: 'staff', login, password }).expect(200);
}
