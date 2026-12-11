import type { StorageProvider } from '../../shared/storage';
import { ProviderIcon } from './ProviderIcon';

/**
 * Home's picture of what HyperDrive does: the connected clouds feeding one drive. Its lines move only
 * while the drive is on or turning on. Decorative: the card's text says the same in words.
 */
export function DriveMap({
  providers,
  letter,
  tone
}: {
  providers: readonly StorageProvider[];
  letter: string;
  tone: 'off' | 'busy' | 'on';
}) {
  const shown = [...new Set(providers)];
  const gap = 76;
  const top = 90 - ((shown.length - 1) * gap) / 2;
  return (
    <svg className={`drive-map drive-map-${tone}`} viewBox="0 0 320 180" aria-hidden="true" focusable="false">
      {shown.map((provider, i) => {
        const y = top + i * gap;
        return (
          <g key={provider}>
            <path className="drive-map-line" d={`M60 ${y} C 120 ${y}, 120 90, 180 90`} />
            <rect className="drive-map-tile" x="4" y={y - 28} width="56" height="56" rx="14" />
            <g transform={`translate(17 ${y - 15}) scale(1.5)`}>
              <ProviderIcon provider={provider} />
            </g>
          </g>
        );
      })}
      <rect className="drive-map-drive" x="180" y="34" width="136" height="112" rx="16" />
      <path className="drive-map-seam" d="M180 114h136" />
      <text className="drive-map-letter" x="248" y="90" textAnchor="middle" fontSize="46">
        {letter}:
      </text>
      <circle className="drive-map-led" cx="294" cy="130" r="5" />
      <path className="drive-map-seam" d="M200 130h44" strokeLinecap="round" />
    </svg>
  );
}
