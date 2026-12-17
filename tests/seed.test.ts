import bcrypt from 'bcryptjs';
import { afterAll, expect, it, vi } from 'vitest';
import { createApp } from '../apps/api/app.js';
import { db } from '../apps/api/db.js';

afterAll(() => db.close());

it('requires demo credentials before opening the database', async () => {
  vi.stubEnv('DEMO_PASSWORD', '');
  try {
    await expect(createApp({ demo: true })).rejects.toThrow('Set DEMO_PASSWORD');
  } finally {
    vi.unstubAllEnvs();
  }
});

it('generates a first admin password when no password is configured', async () => {
  vi.stubEnv('ADMIN_PASSWORD', '');
  vi.stubEnv('DEMO_PASSWORD', '');
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await createApp();
    const message = log.mock.calls.map(call => String(call[0])).find(line => line.startsWith('First admin account'));
    const password = message?.match(/password: (\S+)/)?.[1];
    expect(password).toBeTruthy();
    const admin = (await db.get<{ password_hash: string; must_change_password: number }>(
      "SELECT password_hash, must_change_password FROM users WHERE login_id = 'ADMIN'"))!;
    expect(await bcrypt.compare(password!, admin.password_hash)).toBe(true);
    expect(admin.must_change_password).toBe(1);
  } finally {
    await db.close();
    vi.unstubAllEnvs();
    log.mockRestore();
  }
});

it('uses the demo password for a new admin when ADMIN_PASSWORD is absent', async () => {
  vi.stubEnv('ADMIN_PASSWORD', '');
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await createApp({ demo: true });
    const admin = (await db.get<{ password_hash: string }>(
      "SELECT password_hash FROM users WHERE login_id = 'ADMIN'"))!;
    expect(await bcrypt.compare(process.env.DEMO_PASSWORD!, admin.password_hash)).toBe(true);
  } finally {
    await db.close();
    vi.unstubAllEnvs();
    log.mockRestore();
  }
});

it('uses configured passwords without resetting seeded accounts on restart', async () => {
  const adminPassword = process.env.ADMIN_PASSWORD!;
  const demoPassword = process.env.DEMO_PASSWORD!;
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await createApp({ demo: true });
    const readUser = (login: string) => db.get<{ password_hash: string; must_change_password: number }>(
      'SELECT password_hash, must_change_password FROM users WHERE login_id = ?', [login]);
    const admin = (await readUser('ADMIN'))!;
    const staff = (await readUser('STAFF1'))!;
    const student = (await readUser('EJ2026001'))!;
    expect(await bcrypt.compare(adminPassword, admin.password_hash)).toBe(true);
    expect(await bcrypt.compare(demoPassword, staff.password_hash)).toBe(true);
    expect(await bcrypt.compare(demoPassword, student.password_hash)).toBe(true);
    expect(await bcrypt.compare(demoPassword, admin.password_hash)).toBe(false);
    expect(admin.must_change_password).toBe(0);
    expect(log.mock.calls.flat().join(' ')).not.toContain(adminPassword);
    expect(log.mock.calls.flat().join(' ')).not.toContain(demoPassword);

    vi.stubEnv('ADMIN_PASSWORD', 'different-admin-password');
    vi.stubEnv('DEMO_PASSWORD', 'different-demo-password');
    await createApp({ demo: true });
    expect((await readUser('ADMIN'))!.password_hash).toBe(admin.password_hash);
    expect((await readUser('STAFF1'))!.password_hash).toBe(staff.password_hash);
  } finally {
    vi.unstubAllEnvs();
    log.mockRestore();
  }
});
