/**
 * Build-time configuration of the main process (electron-vite: `MAIN_VITE_*` variables from the
 * environment or an untracked `desktop/.env.local`). Public client ids only; never secrets.
 */
interface ImportMetaEnv {
  readonly MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_ID?: string;
  readonly MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_SECRET?: string;
  readonly MAIN_VITE_HYPERDRIVE_DROPBOX_APP_KEY?: string;
  readonly MAIN_VITE_HYPERDRIVE_DROPBOX_REDIRECT_PORTS?: string;
  readonly MAIN_VITE_HYPERDRIVE_DROPBOX_REDIRECT_HOST?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
