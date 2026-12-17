import bcrypt from 'bcryptjs';
import { z } from 'zod';

// Use bcrypt's own UTF-8 byte count for every user-chosen password.
export const zPassword = (min: number) => z.string().min(min, `Password must be at least ${min} characters`)
  .refine(password => !bcrypt.truncates(password), 'Password exceeds 72 bytes.');
