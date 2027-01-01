import type { Settings } from './lib/defaults';

export type Bindings = {
  DB: D1Database;
  UPLOADS?: R2Bucket;
  ASSETS?: Fetcher;
  BASE_URL: string;
  GOOGLE_DRIVE_ROOT_FOLDER_ID?: string;
  DEMO_MODE?: string;
  SESSION_SECRET?: string;
  BANK_ENC_KEY?: string;
  RESEND_API_KEY?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_REFRESH_TOKEN?: string;
  TURNSTILE_SECRET?: string;
  TURNSTILE_SITE_KEY?: string;
  GITHUB_APP_ID?: string;    // the gallery's GitHub App, which saves the website's files
  GITHUB_APP_KEY?: string;   // its private key file (does not expire)
  GITHUB_API_URL?: string;   // tests only
};

export type Person = {
  id: number;
  name: string;
  email: string | null;
  phone: string | null;
  roles: string[];
  active: number;
  inducted: number;
  tips_hidden: string[];
};

export type Device = {
  id: number;
  name: string;
  current_person_id: number | null;
};

export type Variables = {
  settings: Settings;
  person: Person | null;       // signed-in person (phone / committee pages)
  device: Device | null;       // registered gallery tablet
  deskPerson: Person | null;   // the most recent person to join the shift on this tablet (for small things like tips)
  onShift: Person[];           // everyone currently on shift on this tablet, in the order they arrived
  pinPerson: Person | null;    // committee/treasurer verified by PIN on the tablet (short-lived)
  pinExpires: number;          // when that PIN runs out (ms since 1970)
  pinPageMs?: number;          // set on a PIN-protected page: how long until it must close
  demo: boolean;
  rolesEditable?: boolean;     // Settings › Roles: can this person change roles (set on that page only)
};

export type AppEnv = { Bindings: Bindings; Variables: Variables };
