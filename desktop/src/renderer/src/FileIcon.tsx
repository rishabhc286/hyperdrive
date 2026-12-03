import type { ReactNode } from 'react';
import type { StorageFile } from '../../shared/storage';

/** What kind of item a row is, for its icon (Batch UI-1). Decided from the kind, MIME type and extension only. */
export type FileCategory =
  | 'folder'
  | 'video'
  | 'audio'
  | 'image'
  | 'pdf'
  | 'archive'
  | 'document'
  | 'spreadsheet'
  | 'presentation'
  | 'text'
  | 'link'
  | 'cloud-document'
  | 'file';

const BY_EXTENSION: Readonly<Record<string, FileCategory>> = {
  mp4: 'video', m4v: 'video', mov: 'video', mkv: 'video', avi: 'video', webm: 'video', wmv: 'video', mpg: 'video', mpeg: 'video',
  mp3: 'audio', wav: 'audio', flac: 'audio', m4a: 'audio', aac: 'audio', ogg: 'audio', wma: 'audio', opus: 'audio',
  jpg: 'image', jpeg: 'image', png: 'image', gif: 'image', bmp: 'image', webp: 'image', heic: 'image', svg: 'image', tif: 'image', tiff: 'image',
  pdf: 'pdf',
  zip: 'archive', '7z': 'archive', rar: 'archive', tar: 'archive', gz: 'archive', tgz: 'archive', bz2: 'archive', xz: 'archive',
  doc: 'document', docx: 'document', odt: 'document', rtf: 'document', pages: 'document',
  xls: 'spreadsheet', xlsx: 'spreadsheet', ods: 'spreadsheet', csv: 'spreadsheet', numbers: 'spreadsheet',
  ppt: 'presentation', pptx: 'presentation', odp: 'presentation', key: 'presentation',
  txt: 'text', md: 'text', log: 'text', json: 'text', xml: 'text', ini: 'text', yaml: 'text', yml: 'text'
};

export function fileCategory(file: Pick<StorageFile, 'kind' | 'name' | 'mimeType'>): FileCategory {
  if (file.kind === 'FOLDER') return 'folder';
  if (file.kind === 'SHORTCUT') return 'link';
  if (file.kind === 'PROVIDER_DOCUMENT') return 'cloud-document';
  const dot = file.name.lastIndexOf('.');
  const ext = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : '';
  const byExt = BY_EXTENSION[ext];
  if (byExt) return byExt;
  const mime = file.mimeType ?? '';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('image/')) return 'image';
  if (mime === 'application/pdf') return 'pdf';
  if (mime.startsWith('text/')) return 'text';
  return 'file';
}

/** A page with a folded corner; the mark inside says what kind of file it is. */
function Page({ children }: { children?: ReactNode }) {
  return (
    <>
      <path d="M5 2.5h6.5L16 7v10.5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-14a1 1 0 0 1 1-1Z" fill="var(--surface)" stroke="currentColor" strokeWidth="1.3" />
      <path d="M11.5 2.5V7H16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      {children}
    </>
  );
}

const MARKS: Readonly<Record<Exclude<FileCategory, 'folder'>, ReactNode>> = {
  video: <path d="M8.3 10v5l4.2-2.5Z" fill="currentColor" />,
  audio: <path d="M9 15.2a1.3 1.3 0 1 1-1.3-1.3H9V9.5l3.5-.8v5.1a1.3 1.3 0 1 1-1.3-1.3h1.3" fill="none" stroke="currentColor" strokeWidth="1.2" />,
  image: (
    <>
      <circle cx="8.3" cy="10.5" r="1.1" fill="currentColor" />
      <path d="M6.3 16l2.7-3 1.6 1.6 1.7-2.2 1.9 3.6Z" fill="currentColor" />
    </>
  ),
  pdf: <path d="M7 11h6M7 13.3h6M7 15.6h3.5" stroke="currentColor" strokeWidth="1.2" />,
  archive: <path d="M10 3v2M10 6.5v1.5M10 9.5v1.5M8.8 12.5h2.4v2.6H8.8Z" stroke="currentColor" strokeWidth="1.2" fill="none" />,
  document: <path d="M7 10.5h6M7 12.8h6M7 15.1h4.5" stroke="currentColor" strokeWidth="1.2" />,
  spreadsheet: <path d="M6.8 10.2h6.4v5.6H6.8ZM6.8 13h6.4M10 10.2v5.6" stroke="currentColor" strokeWidth="1.1" fill="none" />,
  presentation: <path d="M6.8 10.2h6.4v4H6.8ZM10 14.2v1.8" stroke="currentColor" strokeWidth="1.2" fill="none" />,
  text: <path d="M7 10.5h6M7 12.8h6M7 15.1h6" stroke="currentColor" strokeWidth="1" />,
  link: <path d="M8.2 14.8l4.4-4.4M9.4 10.4h3.2v3.2" stroke="currentColor" strokeWidth="1.3" fill="none" strokeLinecap="round" strokeLinejoin="round" />,
  'cloud-document': (
    <path d="M7.7 15.2h4.8a1.6 1.6 0 0 0 .2-3.2 2.3 2.3 0 0 0-4.4-.4 1.8 1.8 0 0 0-.6 3.6Z" fill="none" stroke="currentColor" strokeWidth="1.1" />
  ),
  file: null
};

/** Decorative: the row's text already says the type, so screen readers skip the icon. */
export function FileIcon({ file }: { file: Pick<StorageFile, 'kind' | 'name' | 'mimeType'> }) {
  const category = fileCategory(file);
  return (
    <svg className={`file-icon file-icon-${category}`} width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      {category === 'folder' ? (
        <path
          d="M2.5 5.5a1 1 0 0 1 1-1h4.2l1.6 1.8h7.2a1 1 0 0 1 1 1v8.7a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1Z"
          fill="currentColor"
          fillOpacity="0.25"
          stroke="currentColor"
          strokeWidth="1.3"
        />
      ) : (
        <Page>{MARKS[category]}</Page>
      )}
    </svg>
  );
}
