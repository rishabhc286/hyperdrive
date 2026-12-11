import type { StorageProvider } from '../../shared/storage';

/**
 * Small provider marks drawn locally (no remote assets, no third-party logo files). Decorative only;
 * the provider name is always shown as text next to it.
 */
export function ProviderIcon({ provider }: { provider: StorageProvider }) {
  return (
    <svg className="provider-icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
      {provider === 'DROPBOX' ? (
        <path d="M7 3.5 2 6.7l5 3.2 5-3.2Zm10 0-5 3.2 5 3.2 5-3.2ZM2 13.1l5 3.2 5-3.2-5-3.2Zm15-3.2-5 3.2 5 3.2 5-3.2ZM7 17.5l5 3.2 5-3.2-5-3.2Z" fill="#2f7bff" />
      ) : (
        <>
          <path d="M8.6 3.2h6.8L22.4 15h-6.8Z" fill="#f2b01e" />
          <path d="M8.6 3.2 12 9 5 20.8 1.6 15Z" fill="#1fa463" />
          <path d="M8.5 15h13.9L19 20.8H5Z" fill="#3b7cf0" />
        </>
      )}
    </svg>
  );
}
