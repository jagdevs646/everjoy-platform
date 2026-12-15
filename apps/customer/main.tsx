import { mount } from '../../packages/web/shell';
import { PublicApp, CompleteProfile } from '../../packages/web/auth';
import { StudentApp } from './portal';

mount({site:'customer', Login:PublicApp, Dashboard:StudentApp, CompleteProfile});
